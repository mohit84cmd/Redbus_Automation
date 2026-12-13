import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import * as readline from 'node:readline/promises';
import { stdin as inputStream, stdout as outputStream } from 'node:process';
import { parseArgs } from 'node:util';
import dotenv from 'dotenv';
import { chromium } from '@playwright/test';
import { MockApiManager } from '../../tests/utils/MockApiManager';
import { runEvaluationBenchmark } from './eval/BenchmarkSuite';
import { runCalibration } from './eval/CalibrationRunner';
import { healFromPlaywrightReport } from './eval/ReportHealer';
import { GenerateAndFreezeGraph } from './graphs/GenerateAndFreezeGraph';
import { SpecToPrGraph } from './graphs/SpecToPrGraph';
import { resolveLLM } from './llm/LLMProvider';
import { DashboardRenderer } from './metrics/DashboardRenderer';
import { MetricsCollector } from './metrics/MetricsCollector';
import { SelfHealingPage } from './playwright/SelfHealingPage';
import { LLMProviderName, LocatorActionType, UserStoryInput } from './types';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

function printUsage(): void {
  console.log(`
🤖 Self-Healing AI Test Automation & Autonomous Agent Harness (Playwright + TypeScript + LangGraph)

Usage:
  npx tsx src/agent-harness/cli.ts <command> [options]

Commands:
  explore      Explore a plain-English user story in Playwright via LangGraph and freeze it into deterministic TypeScript.
  heal         Run Accessibility-Tree Fallback self-healing on a broken selector (or --demo for multi-scenario RedBus drift).
  heal-report  Heal failed Playwright locator tests from test-results/results.json + error-context.md and generate/apply PR diffs.
  spec-to-pr   Run Spec-to-PR QA pipeline (plan -> generate -> execute <-> fix -> human approval -> PR).
  calibrate    Validate healer/judge agreement against labeled ground-truth cases (stories/healing_calibration.jsonl).
  eval         Run full evaluation benchmark (healing accuracy, P95 latency, token budget, quality gates, Generate-Then-Freeze).
  dashboard    Launch the web-wrapped harness & evaluation dashboard (default: http://127.0.0.1:4173).

Common Options:
  --provider <openai|anthropic|google|local-heuristic>   LLM provider (auto-detected from env if omitted)
  --model <modelName>                                  Override model name

Explore Options:
  --file <path>      JSON user story file (e.g. stories/redbus-search.story.json)
  --story <text>     Inline user story instructions
  --url <url>        Starting URL (default: https://www.redbus.in)
  --title <title>    Test title
  --mock             Enable RedBus offline MockApiManager routes
  --out <dir>        Frozen specs output directory (default: tests/specs/frozen)
  --verify           Execute generated frozen spec with Playwright to measure deterministic replay latency

Heal / Heal-Report Options:
  --demo             Run the 5-scenario RedBus DOM drift recovery demo
  --url <url>        Target URL (default: https://www.redbus.in)
  --selector <sel>   Broken primary selector to heal
  --action <act>     click | fill | check | assertVisible | assertText
  --value <val>      Value for fill/assertText
  --intent <text>    Intended element description
  --mock             Enable RedBus offline MockApiManager routes
  --report <path>    Playwright JSON report path (default: test-results/results.json)
  --apply            Apply generated .diff patches to failing source files

Spec-to-PR Options:
  --ticket <path>    Local ticket Markdown/text file
  --jira <KEY>       Fetch live JIRA ticket (requires JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN)
  --spec <path>      OpenAPI/Swagger YAML or JSON file
  --api-url <url>    Target API base URL
  --ui-url <url>     Target UI base URL
  --pages <paths>    Relative UI routes to snapshot
  --repo <dir>       Target repo/project directory (default: .)
  --docker           Execute generated tests in Playwright Docker container
  --dry-run          Skip git branch/commit/push/gh pr create
  --resume <id>      Resume a paused HITL checkpoint thread ID
  --no-prompt        Pause cleanly at HITL gate and print --resume command
  --yes | --no       Approve or reject PR creation non-interactively

Calibrate / Eval / Dashboard Options:
  --file <path>      Calibration JSONL path (default: stories/healing_calibration.jsonl)
  --threshold <pct>  Minimum calibration agreement % (default: 80)
  --strict           Exit non-zero if any evaluation quality gate fails
  --port <port>      HTTP port for web-wrapped UI (default: 4173)
`);
}

async function cmdExplore(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      file: { type: 'string' },
      story: { type: 'string' },
      url: { type: 'string', default: 'https://www.redbus.in' },
      title: { type: 'string', default: 'Agent Generated User Story' },
      id: { type: 'string', default: `story-${Date.now()}` },
      mock: { type: 'boolean', default: false },
      out: { type: 'string' },
      verify: { type: 'boolean', default: false },
      provider: { type: 'string' },
      model: { type: 'string' },
    },
  });

  let storyInput: UserStoryInput;
  if (values.file) {
    const abs = path.resolve(process.cwd(), values.file);
    storyInput = JSON.parse(fs.readFileSync(abs, 'utf-8')) as UserStoryInput;
  } else if (values.story) {
    storyInput = {
      id: values.id!,
      title: values.title!,
      startUrl: values.url!,
      story: values.story,
      mockMode: values.mock,
      tags: ['@frozen', '@generated'],
    };
  } else {
    throw new Error('Provide either --file <story.json> or --story "<instructions>".');
  }

  const llm = resolveLLM(values.provider as LLMProviderName | undefined, values.model);
  const collector = new MetricsCollector(llm.provider, llm.modelName);
  const browser = await chromium.launch({ headless: true });

  console.log(`\n🧭 [Generate-Then-Freeze] Exploring "${storyInput.title}" via ${llm.provider}/${llm.modelName}...`);

  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const graph = new GenerateAndFreezeGraph({
      llm,
      frozenOutDir: values.out ? path.resolve(process.cwd(), values.out) : undefined,
      verifyFrozen: values.verify,
    });

    const result = await graph.exploreAndFreeze(page, storyInput);
    collector.recordExplorationResult(result);
    const { metrics, metricsJsonPath } = collector.saveArtifacts();
    const dashPath = DashboardRenderer.writeDashboard(metrics, collector.getPrDiffs());

    console.log(`\n✅ Exploration ${result.success ? 'succeeded' : 'completed with warnings'}`);
    console.log(`   Steps recorded   : ${result.steps.length}`);
    console.log(`   Explore latency  : ${result.exploreLatencyMs} ms`);
    console.log(`   Tokens used      : ${result.tokenUsage.totalTokens} ($${result.tokenUsage.estimatedCostUsd.toFixed(6)})`);
    console.log(`   Frozen spec path : ${result.frozenSpecPath}`);
    if (typeof result.frozenReplayLatencyMs === 'number') {
      console.log(
        `   Frozen replay    : ${result.frozenReplayPassed ? 'PASS' : 'FAIL'} in ${result.frozenReplayLatencyMs} ms (${result.speedupFactor}x speedup, 0 tokens)`,
      );
    }
    console.log(`   Metrics JSON     : ${metricsJsonPath}`);
    console.log(`   HTML Dashboard   : ${dashPath}\n`);
    await context.close();
  } finally {
    await browser.close();
  }
}

async function cmdHeal(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      demo: { type: 'boolean', default: false },
      url: { type: 'string', default: 'https://www.redbus.in' },
      selector: { type: 'string' },
      action: { type: 'string', default: 'click' },
      value: { type: 'string' },
      intent: { type: 'string' },
      mock: { type: 'boolean', default: false },
      provider: { type: 'string' },
      model: { type: 'string' },
    },
  });

  const llm = resolveLLM(values.provider as LLMProviderName | undefined, values.model);
  const collector = new MetricsCollector(llm.provider, llm.modelName);
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext();
    if (values.mock || values.demo) {
      await MockApiManager.injectFullMockSuite(context);
    }
    const page = await context.newPage();
    const healing = new SelfHealingPage(page, {
      llm,
      metricsCollector: collector,
      primaryTimeoutMs: 800,
    });

    if (values.demo || !values.selector) {
      console.log(`\n🩹 [Self-Healing Demo] Running RedBus DOM drift recovery via ${llm.provider}/${llm.modelName}...`);
      await page.goto('https://www.redbus.in', { waitUntil: 'domcontentloaded' });

      const r1 = await healing.fill('.sc-broken-source-input', 'Mumbai', {
        intent: 'Enter source city in From input field',
      });
      const r2 = await healing.fill('input#stale_dest_field', 'Pune', {
        intent: 'Enter destination city in To input field',
      });
      const r3 = await healing.click('.searchButtonWrapper___OLD999', {
        intent: 'Click Search buses submit button',
      });
      await page.waitForURL(/bus-tickets/i, { timeout: 5_000 }).catch(() => {});
      const r4 = await healing.check('input.legacy-ac-filter', {
        intent: 'Check AC filter checkbox',
      });
      const r5 = await healing.click('button.viewSeats___DEAD01', {
        intent: 'Click View Seats button',
      });

      for (const r of [r1, r2, r3, r4, r5]) {
        if (r) {
          console.log(
            `   • ${r.brokenSelector}  ──▶  ${r.healedLocatorCode}  (ref=${r.targetRef}, conf=${Math.round(r.confidence * 100)}%, ${r.healingLatencyMs}ms, ${r.tokenUsage.totalTokens} tokens)`,
          );
        }
      }
    } else {
      await page.goto(values.url!, { waitUntil: 'domcontentloaded' });
      const act = values.action as LocatorActionType;
      let res = null;
      if (act === 'fill') {
        res = await healing.fill(values.selector, values.value ?? '', { intent: values.intent });
      } else if (act === 'check') {
        res = await healing.check(values.selector, { intent: values.intent });
      } else if (act === 'assertVisible') {
        res = await healing.assertVisible(values.selector, { intent: values.intent });
      } else if (act === 'assertText') {
        res = await healing.assertText(values.selector, values.value ?? '', { intent: values.intent });
      } else {
        res = await healing.click(values.selector, { intent: values.intent });
      }
      if (res) {
        console.log(`\n🩹 Healed "${res.brokenSelector}" -> ${res.healedLocatorCode}`);
        console.log(res.prDiff?.unifiedDiff ?? '');
      } else {
        console.log(`\n✅ Primary selector "${values.selector}" succeeded without needing healing.`);
      }
    }

    const { metrics, metricsJsonPath, reportMdPath } = collector.saveArtifacts();
    const dashPath = DashboardRenderer.writeDashboard(metrics, collector.getPrDiffs());
    console.log(`\n📊 Healing Accuracy: ${metrics.healing.accuracyPercent}% | Total Tokens: ${metrics.tokens.totalTokens}`);
    console.log(`   PR Diffs        : agent-results/pr-diffs.md`);
    console.log(`   Metrics JSON    : ${metricsJsonPath}`);
    console.log(`   Report Markdown : ${reportMdPath}`);
    console.log(`   HTML Dashboard  : ${dashPath}\n`);

    await context.close();
  } finally {
    await browser.close();
  }
}

async function cmdHealReport(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      report: { type: 'string', default: 'test-results/results.json' },
      apply: { type: 'boolean', default: false },
      provider: { type: 'string' },
      model: { type: 'string' },
    },
  });

  console.log(`\n🩹 [Heal-Report] Inspecting ${values.report} for failed Playwright locators...`);
  const summary = await healFromPlaywrightReport({
    reportPath: path.resolve(process.cwd(), values.report!),
    apply: values.apply,
    provider: values.provider as LLMProviderName | undefined,
    model: values.model,
  });

  console.log(`\n══════════════════════════════════════════════════════════════════════`);
  console.log(`  Failures in Report       : ${summary.failuresFound}`);
  console.log(`  Locator Timeouts Detected: ${summary.locatorFailuresDetected}`);
  console.log(`  Healed & Diffs Generated : ${summary.healedCount}`);
  console.log(`  Patches Applied          : ${summary.appliedCount}`);
  console.log(`  Unhealed / Ambiguous     : ${summary.failedHealCount}`);
  console.log(`  Tokens Used              : ${summary.tokenUsage.totalTokens}`);
  if (summary.appliedFiles.length > 0) {
    console.log(`  Modified Files           : ${summary.appliedFiles.join(', ')}`);
  }
  console.log(`══════════════════════════════════════════════════════════════════════\n`);
}

async function cmdSpecToPr(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      ticket: { type: 'string' },
      jira: { type: 'string' },
      spec: { type: 'string' },
      'api-url': { type: 'string' },
      'ui-url': { type: 'string' },
      pages: { type: 'string', multiple: true },
      repo: { type: 'string', default: '.' },
      docker: { type: 'boolean', default: false },
      mock: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      resume: { type: 'string' },
      'no-prompt': { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
      no: { type: 'boolean', default: false },
      provider: { type: 'string' },
      model: { type: 'string' },
    },
  });

  const llm = resolveLLM(values.provider as LLMProviderName | undefined, values.model);
  const graph = new SpecToPrGraph(llm);

  if (values.resume) {
    const answer: 'yes' | 'no' = values.yes ? 'yes' : 'no';
    const resumed = await graph.resume(values.resume, answer);
    if (resumed.prUrl) {
      console.log(`✅ Resumed thread ${values.resume} -> PR: ${resumed.prUrl}`);
    } else {
      console.log(`ℹ️  Resumed thread ${values.resume} (approved=${resumed.approved}).`);
    }
    return;
  }

  if ((!values.ticket && !values.jira) || !values.spec || !values['api-url'] || !values['ui-url']) {
    throw new Error(
      'Required flags: (--ticket <path> | --jira <KEY>) --spec <path> --api-url <url> --ui-url <url> [--pages /] [--repo ..]',
    );
  }

  const pages = [...(values.pages ?? []), ...positionals].filter(Boolean);

  console.log(
    `\n🚀 [Spec-to-PR] Starting cyclic Supervisor-Worker pipeline via ${llm.provider}/${llm.modelName}...`,
  );

  const initial = await graph.start({
    ticket: values.ticket ? fs.readFileSync(path.resolve(process.cwd(), values.ticket), 'utf-8') : '',
    jiraIssueKey: values.jira,
    spec: fs.readFileSync(path.resolve(process.cwd(), values.spec), 'utf-8'),
    apiUrl: values['api-url'],
    uiUrl: values['ui-url'],
    pages: pages.length > 0 ? pages : ['/'],
    repo: values.repo!,
    useDocker: values.docker,
    mockMode: values.mock,
    dryRun: values['dry-run'],
  });

  if (initial.paused && initial.reviewPayload) {
    console.log(JSON.stringify(initial.reviewPayload, null, 2));
    console.log(`\nReview the generated files in: ${initial.workdir}`);
    console.log(`Checkpoint thread ID: ${initial.threadId}`);

    if (values['no-prompt']) {
      console.log(
        `⏸️  Paused at HITL gate (interruptBefore: openPr). Resume later with:\n   npx tsx src/agent-harness/cli.ts spec-to-pr --resume ${initial.threadId} --yes`,
      );
      return;
    }

    let answer: 'yes' | 'no' = 'no';
    if (values.yes) {
      answer = 'yes';
    } else if (values.no) {
      answer = 'no';
    } else {
      const rl = readline.createInterface({ input: inputStream, output: outputStream });
      try {
        const raw = (await rl.question('Open the PR? (yes/no): ')).trim().toLowerCase();
        answer = raw === 'yes' ? 'yes' : 'no';
      } finally {
        rl.close();
      }
    }

    const final = await graph.resume(initial.threadId, answer);
    if (final.prUrl) {
      console.log(`✅ PR step completed: ${final.prUrl}`);
    } else {
      console.log(`ℹ️  Skipped PR creation (approved=${final.approved}).`);
    }
  }
}

async function cmdCalibrate(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      file: { type: 'string', default: 'stories/healing_calibration.jsonl' },
      threshold: { type: 'string', default: '80' },
      provider: { type: 'string' },
      model: { type: 'string' },
    },
  });

  const thresholdPercent = Number(values.threshold) || 80;
  console.log(`\n🧪 Calibrating healer against ${values.file} (threshold >= ${thresholdPercent}%)...`);
  const result = await runCalibration({
    labelsPath: values.file,
    thresholdPercent,
    provider: values.provider as LLMProviderName | undefined,
    model: values.model,
  });

  console.log(`\n══════════════════════════════════════════════════════════════════════`);
  console.log(`  Provider / Model   : ${result.provider} / ${result.model}`);
  console.log(`  Agreement          : ${result.agreementPercent}% (${result.agreedCases}/${result.totalCases})`);
  console.log(`  Threshold          : >= ${result.thresholdPercent}% (${result.passed ? 'PASS' : 'FAIL'})`);
  console.log(`  Tokens / Duration  : ${result.tokenUsage.totalTokens} tokens / ${result.durationMs} ms`);
  console.log(`══════════════════════════════════════════════════════════════════════`);

  if (result.disagreements.length > 0) {
    console.log(`\nDisagreements:`);
    for (const d of result.disagreements) {
      console.log(`  • [${d.id}] ${d.description}: expected=${d.expectedOutcome}, actual=${d.actualOutcome} (${d.details})`);
    }
  }

  if (!result.passed) {
    process.exitCode = 1;
  }
}

async function cmdEval(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      provider: { type: 'string' },
      model: { type: 'string' },
      'no-verify': { type: 'boolean', default: false },
      strict: { type: 'boolean', default: false },
    },
  });

  console.log(`\n📈 Running Self-Healing & Generate-Then-Freeze Evaluation Suite...`);
  const { metrics, metricsJsonPath, reportMdPath, dashboardHtmlPath } =
    await runEvaluationBenchmark({
      provider: values.provider as LLMProviderName | undefined,
      model: values.model,
      verifyFrozen: !values['no-verify'],
    });

  console.log(`\n══════════════════════════════════════════════════════════════════════`);
  console.log(`  Provider / Model         : ${metrics.provider} / ${metrics.model}`);
  console.log(`  Locator Healing Accuracy : ${metrics.healing.accuracyPercent}% (${metrics.healing.verifiedActions}/${metrics.healing.totalHealingAttempts} verified)`);
  console.log(`  Healing Avg / P95        : ${metrics.healing.avgHealingLatencyMs} ms / ${metrics.healing.p95HealingLatencyMs} ms (Primary avg: ${metrics.healing.avgPrimaryLatencyMs} ms)`);
  console.log(`  Stories Explored/Frozen  : ${metrics.generation.storiesFrozen}/${metrics.generation.storiesExplored} (${metrics.generation.totalStepsGenerated} steps)`);
  console.log(`  Frozen Replay Pass Rate  : ${metrics.generation.frozenReplayPassed}/${metrics.generation.frozenReplayAttempts} (${metrics.generation.speedupFactor}x vs explore)`);
  console.log(`  Token Usage / Est. Cost  : ${metrics.tokens.totalTokens} tokens ($${metrics.tokens.estimatedCostUsd.toFixed(6)})`);
  console.log(`  Total Benchmark Latency  : ${metrics.totalExecutionLatencyMs} ms`);
  console.log(`  PR Diffs Logged          : ${metrics.prDiffsCount} (agent-results/pr-diffs.md)`);
  if (metrics.qualityGates) {
    console.log(`  Quality Gates            : ${metrics.qualityGates.passed ? 'PASS' : 'FAIL'}`);
    for (const c of metrics.qualityGates.checks) {
      console.log(`    - ${c.name}: ${c.actual} (${c.threshold}) -> ${c.passed ? 'PASS' : 'FAIL'}`);
    }
  }
  console.log(`══════════════════════════════════════════════════════════════════════`);
  console.log(`  JSON Report    : ${metricsJsonPath}`);
  console.log(`  Markdown Report: ${reportMdPath}`);
  console.log(`  HTML Dashboard : ${dashboardHtmlPath}\n`);

  if (values.strict && metrics.qualityGates && !metrics.qualityGates.passed) {
    process.exitCode = 1;
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

async function cmdDashboard(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: 'string', default: '4173' },
    },
  });
  const port = Number(values.port) || 4173;
  const resultsDir = path.resolve(process.cwd(), 'agent-results');
  const metricsPath = path.join(resultsDir, 'metrics.json');

  const server = http.createServer(async (req, res) => {
    const url = req.url || '/';

    if (req.method === 'GET' && url === '/api/metrics') {
      if (fs.existsSync(metricsPath)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(fs.readFileSync(metricsPath, 'utf-8'));
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ metrics: null, prDiffs: [] }));
      }
      return;
    }

    if (req.method === 'POST' && url === '/api/eval') {
      try {
        const out = await runEvaluationBenchmark({ verifyFrozen: true });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out.metrics));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
      return;
    }

    if (req.method === 'POST' && url === '/api/explore') {
      try {
        const raw = await readBody(req);
        const body = JSON.parse(raw) as Partial<UserStoryInput> & { verifyFrozen?: boolean };
        const startUrl = body.startUrl || 'https://www.redbus.in';
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(startUrl);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid startUrl.' }));
          return;
        }
        if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'startUrl must use http:// or https://.' }));
          return;
        }
        if (!body.story || !body.story.trim()) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'story must be non-empty.' }));
          return;
        }
        const story: UserStoryInput = {
          id: body.id || `web-story-${Date.now()}`,
          title: body.title || 'Web Wrapper Story',
          startUrl: parsedUrl.toString(),
          story: body.story,
          mockMode: body.mockMode ?? true,
        };
        const llm = resolveLLM();
        const browser = await chromium.launch({ headless: true });
        try {
          const ctx = await browser.newContext();
          const page = await ctx.newPage();
          const graph = new GenerateAndFreezeGraph({ llm, verifyFrozen: body.verifyFrozen ?? false });
          const result = await graph.exploreAndFreeze(page, story);
          await ctx.close();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } finally {
          await browser.close();
        }
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
      return;
    }

    // Serve rendered dashboard + interactive web wrapper panel
    let html: string;
    if (fs.existsSync(metricsPath)) {
      const parsed = JSON.parse(fs.readFileSync(metricsPath, 'utf-8'));
      html = DashboardRenderer.renderHtml(parsed.metrics, parsed.prDiffs ?? []);
    } else {
      const emptyCollector = new MetricsCollector('local-heuristic', 'heuristic-v1');
      html = DashboardRenderer.renderHtml(emptyCollector.computeMetrics(), []);
    }

    const webControls = `
<section class="container" style="margin-top:24px;border-top:1px solid #334155;padding-top:20px;">
  <h2>Web-Wrapped Runner Controls</h2>
  <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
    <button id="runEvalBtn" style="padding:10px 16px;background:#38bdf8;color:#0f172a;font-weight:700;border:0;border-radius:8px;cursor:pointer;">Run Full Evaluation Benchmark</button>
    <span id="evalStatus" style="color:#94a3b8;align-self:center;"></span>
  </div>
  <form id="storyForm" style="background:#1e293b;border:1px solid #334155;border-radius:10px;padding:16px;display:grid;gap:10px;">
    <strong>Generate-Then-Freeze from User Story</strong>
    <input id="storyTitle" placeholder="Title" value="RedBus Bus Search Flow" style="padding:8px;background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:6px;" />
    <input id="storyUrl" placeholder="Start URL" value="https://www.redbus.in" style="padding:8px;background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:6px;" />
    <textarea id="storyText" rows="4" style="padding:8px;background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:6px;">Enter "Mumbai" into Source City.
Enter "Pune" into Destination City.
Click the Search buses button.
Verify URL contains "bus-tickets".</textarea>
    <label style="font-size:0.9rem;color:#cbd5e1;"><input id="storyMock" type="checkbox" checked /> Use RedBus MockApiManager</label>
    <button type="submit" style="width:max-content;padding:10px 16px;background:#22c55e;color:#0f172a;font-weight:700;border:0;border-radius:8px;cursor:pointer;">Explore &amp; Freeze Spec</button>
    <pre id="storyOut" style="display:none;background:#0b1220;padding:12px;border-radius:6px;overflow-x:auto;font-size:0.82rem;"></pre>
  </form>
</section>
<script>
document.getElementById('runEvalBtn').addEventListener('click', async () => {
  const s = document.getElementById('evalStatus');
  s.textContent = 'Running benchmark...';
  const r = await fetch('/api/eval', { method: 'POST' });
  if (r.ok) { location.reload(); } else { s.textContent = 'Failed: ' + await r.text(); }
});
document.getElementById('storyForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = document.getElementById('storyOut');
  out.style.display = 'block';
  out.textContent = 'Exploring user story with LangGraph...';
  const r = await fetch('/api/explore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: document.getElementById('storyTitle').value,
      startUrl: document.getElementById('storyUrl').value,
      story: document.getElementById('storyText').value,
      mockMode: document.getElementById('storyMock').checked,
    }),
  });
  const data = await r.json();
  out.textContent = data.frozenCode || JSON.stringify(data, null, 2);
});
</script>`;

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html.replace('</body>', `${webControls}\n</body>`));
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`\n🌐 Web-Wrapped Self-Healing Harness Dashboard running at: http://127.0.0.1:${port}\n`);
  });
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    printUsage();
    return;
  }

  switch (command) {
    case 'explore':
      await cmdExplore(rest);
      break;
    case 'heal':
      await cmdHeal(rest);
      break;
    case 'heal-report':
      await cmdHealReport(rest);
      break;
    case 'spec-to-pr':
      await cmdSpecToPr(rest);
      break;
    case 'calibrate':
      await cmdCalibrate(rest);
      break;
    case 'eval':
      await cmdEval(rest);
      break;
    case 'dashboard':
      await cmdDashboard(rest);
      break;
    default:
      console.error(`Unknown command: ${command}`);
      printUsage();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error('❌ Harness Error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
