import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { parseArgs } from 'node:util';
import dotenv from 'dotenv';
import { chromium } from '@playwright/test';
import { MockApiManager } from '../../tests/utils/MockApiManager';
import { runEvaluationBenchmark } from './eval/BenchmarkSuite';
import { GenerateAndFreezeGraph } from './graphs/GenerateAndFreezeGraph';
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
  explore     Explore a plain-English user story in Playwright via LangGraph and freeze it into deterministic TypeScript.
  heal        Run Accessibility-Tree Fallback self-healing on a broken selector (or --demo for multi-scenario RedBus drift).
  eval        Run full evaluation benchmark (healing accuracy, token usage, execution latency, Generate-Then-Freeze speedup).
  dashboard   Launch the web-wrapped harness & evaluation dashboard (default: http://localhost:4173).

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

Heal Options:
  --demo             Run the 5-scenario RedBus DOM drift recovery demo
  --url <url>        Target URL (default: https://www.redbus.in)
  --selector <sel>   Broken primary selector to heal
  --action <act>     click | fill | check | assertVisible | assertText
  --value <val>      Value for fill/assertText
  --intent <text>    Intended element description
  --mock             Enable RedBus offline MockApiManager routes

Dashboard Options:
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

async function cmdEval(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      provider: { type: 'string' },
      model: { type: 'string' },
      'no-verify': { type: 'boolean', default: false },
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
  console.log(`  Avg Primary vs Healing   : ${metrics.healing.avgPrimaryLatencyMs} ms vs ${metrics.healing.avgHealingLatencyMs} ms`);
  console.log(`  Stories Explored/Frozen  : ${metrics.generation.storiesFrozen}/${metrics.generation.storiesExplored} (${metrics.generation.totalStepsGenerated} steps)`);
  console.log(`  Frozen Replay Pass Rate  : ${metrics.generation.frozenReplayPassed}/${metrics.generation.frozenReplayAttempts} (${metrics.generation.speedupFactor}x vs explore)`);
  console.log(`  Token Usage / Est. Cost  : ${metrics.tokens.totalTokens} tokens ($${metrics.tokens.estimatedCostUsd.toFixed(6)})`);
  console.log(`  Total Benchmark Latency  : ${metrics.totalExecutionLatencyMs} ms`);
  console.log(`  PR Diffs Logged          : ${metrics.prDiffsCount} (agent-results/pr-diffs.md)`);
  console.log(`══════════════════════════════════════════════════════════════════════`);
  console.log(`  JSON Report    : ${metricsJsonPath}`);
  console.log(`  Markdown Report: ${reportMdPath}`);
  console.log(`  HTML Dashboard : ${dashboardHtmlPath}\n`);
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
        const story: UserStoryInput = {
          id: body.id || `web-story-${Date.now()}`,
          title: body.title || 'Web Wrapper Story',
          startUrl: body.startUrl || 'https://www.redbus.in',
          story: body.story || '',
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

  server.listen(port, () => {
    console.log(`\n🌐 Web-Wrapped Self-Healing Harness Dashboard running at: http://localhost:${port}\n`);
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
