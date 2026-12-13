// =============================================================================
// self-healing-harness.spec.ts
// End-to-End Verification of Self-Healing Accessibility-Tree Fallback &
// Generate-Then-Freeze LangGraph Harness
// =============================================================================

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage } from '@langchain/core/messages';
import { test, expect } from '../../src/agent-harness/playwright/healingFixture';
import { MockApiManager } from '../utils/MockApiManager';
import { GenerateAndFreezeGraph } from '../../src/agent-harness/graphs/GenerateAndFreezeGraph';
import { SelfHealingGraph } from '../../src/agent-harness/graphs/SelfHealingGraph';
import {
  SpecToPrGraph,
  isSafeGeneratedPath,
  weakensTest,
} from '../../src/agent-harness/graphs/SpecToPrGraph';
import { runCalibration } from '../../src/agent-harness/eval/CalibrationRunner';
import { healFromPlaywrightReport } from '../../src/agent-harness/eval/ReportHealer';
import { formatJiraIssueMarkdown } from '../../src/agent-harness/integrations/JiraClient';
import { resolveLLM } from '../../src/agent-harness/llm/LLMProvider';

test.describe('🤖 Self-Healing AI Harness & Generate-Then-Freeze @smoke @agent', () => {
  test.use({ storageState: undefined, llmProvider: 'local-heuristic' });

  test('SH-001 | Heals broken DOM locators via Accessibility-Tree Fallback and logs PR diffs', async ({
    page,
    healingPage,
    agentMetrics,
  }) => {
    await MockApiManager.injectFullMockSuite(page);
    await page.goto('https://www.redbus.in', { waitUntil: 'domcontentloaded' });

    // Intentionally broken/drifted selectors simulating production DOM changes
    const srcHeal = await healingPage.fill('.drifted-source-box___xyz', 'Mumbai', {
      intent: 'Enter source city into From input',
    });
    expect(srcHeal).not.toBeNull();
    expect(srcHeal!.provider).toBe('local-heuristic');
    expect(srcHeal!.healed).toBe(true);
    expect(srcHeal!.actionSucceeded).toBe(true);
    expect(srcHeal!.prDiff?.unifiedDiff).toContain('--- a/');
    expect(srcHeal!.prDiff?.unifiedDiff).toContain('+++ b/');

    const destHeal = await healingPage.fill('input#deprecated_destination', 'Pune', {
      intent: 'Enter destination city into To input',
    });
    expect(destHeal!.healed).toBe(true);

    const btnHeal = await healingPage.click('.searchButtonWrapper___999old', {
      intent: 'Click Search buses button',
    });
    expect(btnHeal!.healed).toBe(true);

    await expect(page).toHaveURL(/bus-tickets/i);

    // Healthy primary selector should succeed with 0 healing tokens
    const healthyCheck = await healingPage.check('input[aria-label="AC"]', {
      intent: 'Check AC filter',
    });
    expect(healthyCheck).toBeNull();

    const summary = agentMetrics.computeMetrics();
    expect(summary.healing.totalHealingAttempts).toBe(3);
    expect(summary.healing.verifiedActions).toBe(3);
    expect(summary.healing.accuracyPercent).toBe(100);
    expect(summary.qualityGates?.passed).toBe(true);
    expect(summary.tokens.totalTokens).toBeGreaterThan(0);
    expect(summary.prDiffsCount).toBe(3);
  });

  test('SH-002 | Explores user story via LangGraph and freezes deterministic TypeScript spec', async ({
    page,
    agentMetrics,
  }) => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'frozen-specs-'));
    const llm = resolveLLM('local-heuristic');
    const graph = new GenerateAndFreezeGraph({
      llm,
      frozenOutDir: tmpOut,
      verifyFrozen: false,
    });

    const result = await graph.exploreAndFreeze(page, {
      id: 'story-e2e-freeze',
      title: 'RedBus Search & Freeze',
      startUrl: 'https://www.redbus.in',
      mockMode: true,
      tags: ['@smoke', '@frozen'],
      story: [
        'Enter "Mumbai" into Source City.',
        'Enter "Pune" into Destination City.',
        'Click the Search buses button.',
        'Verify URL contains "bus-tickets".',
        'Verify "View Seats" is visible.',
      ].join('\n'),
    });

    agentMetrics.recordExplorationResult(result);

    expect(result.success).toBe(true);
    expect(result.steps.length).toBeGreaterThanOrEqual(5);
    expect(result.frozenSpecPath).toBeTruthy();
    expect(fs.existsSync(result.frozenSpecPath!)).toBe(true);

    const frozenContent = fs.readFileSync(result.frozenSpecPath!, 'utf-8');
    expect(frozenContent).toContain("import { test, expect } from '@playwright/test'");
    expect(frozenContent).toContain(".fill('Mumbai')");
    expect(frozenContent).toContain(".fill('Pune')");
    expect(frozenContent).toContain('.click()');
    expect(frozenContent).toContain('toHaveURL(/bus-tickets/i)');
    // Verify frozen code contains zero LLM/LangGraph imports
    expect(frozenContent).not.toContain('@langchain');
    expect(frozenContent).not.toContain('SelfHealingPage');

    fs.rmSync(tmpOut, { recursive: true, force: true });
  });

  test('SH-003 | Fails when nothing in the accessibility tree matches the broken selector', async ({
    page,
    healingPage,
    agentMetrics,
  }) => {
    await MockApiManager.injectFullMockSuite(page);
    await page.goto('https://www.redbus.in', { waitUntil: 'domcontentloaded' });

    await expect(
      healingPage.click('.nonexistent-checkout-btn', {
        intent: 'Click Proceed to Checkout button',
        timeoutMs: 500,
      }),
    ).rejects.toThrow(/No matching accessibility element|could not recover/i);

    const history = healingPage.getHealingHistory();
    expect(history).toHaveLength(1);
    expect(history[0].healed).toBe(false);
    expect(history[0].actionSucceeded).toBe(false);
    expect(history[0].prDiff).toBeUndefined();

    const summary = agentMetrics.computeMetrics();
    expect(summary.healing.totalHealingAttempts).toBe(1);
    expect(summary.healing.failedHeals).toBe(1);
    expect(summary.healing.verifiedActions).toBe(0);
    expect(summary.prDiffsCount).toBe(0);
  });

  test('SH-004 | Fails when several elements match ambiguously', async ({
    page,
    healingPage,
    agentMetrics,
  }) => {
    await page.setContent(`<!DOCTYPE html>
      <html>
        <body>
          <main>
            <div id="clicked">none</div>
            <div class="bus-card">
              <span>Operator A</span>
              <button onclick="document.getElementById('clicked').textContent='A'">View Seats</button>
            </div>
            <div class="bus-card">
              <span>Operator B</span>
              <button onclick="document.getElementById('clicked').textContent='B'">View Seats</button>
            </div>
          </main>
        </body>
      </html>`);

    // 1. Accessibility-level ambiguity: both "View Seats" buttons tie in the ARIA snapshot
    await expect(
      healingPage.click('.stale-view-seats-btn', {
        intent: 'Click View Seats button',
        timeoutMs: 500,
      }),
    ).rejects.toThrow(/Ambiguous match|could not recover/i);

    await expect(page.locator('#clicked')).toHaveText('none');
    const history = healingPage.getHealingHistory();
    expect(history).toHaveLength(1);
    expect(history[0].healed).toBe(false);
    expect(history[0].actionSucceeded).toBe(false);
    expect(history[0].prDiff).toBeUndefined();
    expect(agentMetrics.computeMetrics().healing.failedHeals).toBe(1);

    // 2. DOM-level uniqueness guard: even if an LLM returns one ref, SelfHealingGraph rejects matchCount > 1
    class SingleRefStubModel extends BaseChatModel {
      _llmType() {
        return 'stub';
      }
      async _generate(messages: any[]) {
        const promptText = messages.map((m) => String(m.content)).join('\n');
        const refMatch = promptText.match(/button "View Seats" \[ref=(e\d+)\]/);
        const pickedRef = refMatch ? refMatch[1] : 'e4';
        return {
          generations: [
            {
              text: '',
              message: new AIMessage(
                JSON.stringify({
                  targetRef: pickedRef,
                  role: 'button',
                  accessibleName: 'View Seats',
                  suggestedPlaywrightCode: "page.getByRole('button', { name: 'View Seats' })",
                  confidence: 0.95,
                  rationale: 'Stubbed single ref to verify DOM uniqueness guard',
                }),
              ),
            },
          ],
        };
      }
    }

    const graph = new SelfHealingGraph({
      llm: { provider: 'local-heuristic', modelName: 'stub', model: new SingleRefStubModel({}) },
    });
    const domGuardResult = await graph.heal(page, {
      brokenSelector: '.stale-view-seats-btn',
      action: 'click',
      intent: 'Click View Seats button',
      errorMessage: 'Timeout',
    });

    expect(domGuardResult.healed).toBe(false);
    expect(domGuardResult.verifiedUniqueMatch).toBe(false);
    expect(domGuardResult.actionSucceeded).toBe(false);
    expect(domGuardResult.error).toMatch(/Ambiguous match: 2 DOM elements match/i);
    await expect(page.locator('#clicked')).toHaveText('none');
  });

  test('SH-005 | Calibration gate meets >=80% agreement against labeled ground truth', async () => {
    const calibration = await runCalibration({
      labelsPath: 'stories/healing_calibration.jsonl',
      thresholdPercent: 80,
      provider: 'local-heuristic',
    });

    expect(calibration.totalCases).toBe(8);
    expect(calibration.agreementPercent).toBeGreaterThanOrEqual(80);
    expect(calibration.passed).toBe(true);
    expect(calibration.disagreements).toEqual([]);
  });

  test('SH-006 | SpecToPr safety guards reject unsafe paths and weakened assertions', () => {
    expect(isSafeGeneratedPath('tests/api/search.spec.ts')).toBe(true);
    expect(isSafeGeneratedPath('pages/SearchPage.ts')).toBe(true);
    expect(isSafeGeneratedPath('../escape.ts')).toBe(false);
    expect(isSafeGeneratedPath('/abs/tests/a.ts')).toBe(false);
    expect(isSafeGeneratedPath('tests/a.js')).toBe(false);
    expect(isSafeGeneratedPath('src/evil.ts')).toBe(false);

    const orig = `expect(a).toBe(1);\nexpect(b).toBe(2);`;
    expect(weakensTest(orig, `expect(a).toBe(1);`)).toBe(true);
    expect(weakensTest(orig, `test.skip('x', () => {});\n${orig}`)).toBe(true);
    expect(weakensTest(orig, `test.only('x', () => {});\n${orig}`)).toBe(true);
    expect(weakensTest(orig, `${orig}\nexpect(c).toBe(3);`)).toBe(false);
  });

  test('SH-007 | SpecToPrGraph plans, generates API+UI tests, executes them, and pauses for approval', async () => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/search') {
        const from = reqUrl.searchParams.get('from');
        const to = reqUrl.searchParams.get('to');
        if (!from || !to) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Missing from/to' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ buses: [{ operator: 'IntrCity', route: 'valid' }] }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!DOCTYPE html><html><body><main>
        <input aria-label="Source City" placeholder="From" />
        <input aria-label="Destination City" placeholder="To" />
        <button>Search Buses</button>
      </main></body></html>`);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    let workdir = '';
    const cpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-cp-'));
    try {
      const llm = resolveLLM('local-heuristic');
      const graph = new SpecToPrGraph(llm, { checkpointDir: cpDir });
      const started = await graph.start(
        {
          ticket: fs.readFileSync(path.resolve(process.cwd(), 'stories/sample-ticket.md'), 'utf-8'),
          spec: fs.readFileSync(path.resolve(process.cwd(), 'stories/sample-openapi.yaml'), 'utf-8'),
          apiUrl: baseUrl,
          uiUrl: baseUrl,
          pages: ['/'],
          repo: process.cwd(),
          dryRun: true,
        },
        `sh007-${Date.now()}`,
      );
      workdir = started.workdir;

      expect(started.paused).toBe(true);
      expect(started.passed).toBe(true);
      expect(started.supervisorTrace).toEqual([
        'planner',
        'apiGenerator',
        'uiGenerator',
        'executor',
        'review',
      ]);
      expect(started.reviewPayload?.files).toContain('tests/api/generated.api.spec.ts');
      expect(started.reviewPayload?.files).toContain('pages/GeneratedPage.ts');
      expect(started.reviewPayload?.files).toContain('tests/ui/generated.ui.spec.ts');

      const resumed = await graph.resume(started.threadId, 'no');
      expect(resumed.paused).toBe(false);
      expect(resumed.approved).toBe(false);
      expect(resumed.prUrl).toBeUndefined();
    } finally {
      server.close();
      if (workdir && fs.existsSync(workdir)) {
        fs.rmSync(workdir, { recursive: true, force: true });
      }
      fs.rmSync(cpDir, { recursive: true, force: true });
    }
  });

  test('SH-008 | Cyclic Supervisor-Worker repairs broken locator via Fixer and resumes persisted checkpoint', async () => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/search') {
        const from = reqUrl.searchParams.get('from');
        const to = reqUrl.searchParams.get('to');
        if (!from || !to) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Missing params' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ buses: [{ operator: 'IntrCity' }] }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!DOCTYPE html><html><body><main>
        <input aria-label="Source City" placeholder="From" />
        <input aria-label="Destination City" placeholder="To" />
        <button>Search Buses</button>
      </main></body></html>`);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Wrap local-heuristic so uiGenerator initially emits a drifted selector (.stale-search-buses-btn)
    const baseLlm = resolveLLM('local-heuristic');
    class DriftedUiGenModel extends BaseChatModel {
      _llmType() {
        return 'drifted-ui-gen';
      }
      async _generate(messages: any[], options: any, runManager: any) {
        const prompt = messages.map((m) => String(m.content)).join('\n');
        if (prompt.includes('"task":"SPEC_TO_PR_UI_TESTS"')) {
          return {
            generations: [
              {
                text: '',
                message: new AIMessage(
                  JSON.stringify({
                    files: [
                      {
                        path: 'pages/GeneratedPage.ts',
                        content: `import { Page, expect } from '@playwright/test';
export class GeneratedPage {
  constructor(private readonly page: Page) {}
  async open() { await this.page.goto('/', { waitUntil: 'domcontentloaded' }); }
  async clickSearch() { await this.page.locator('.stale-search-buses-btn').click(); }
}`,
                      },
                      {
                        path: 'tests/ui/generated.ui.spec.ts',
                        content: `import { test, expect } from '@playwright/test';
import { GeneratedPage } from '../../pages/GeneratedPage';
test('ui flow', async ({ page }) => {
  const pom = new GeneratedPage(page);
  await pom.open();
  await pom.clickSearch();
  await expect(page.locator('body')).toBeVisible();
});`,
                      },
                    ],
                  }),
                ),
              },
            ],
          };
        }
        return (baseLlm.model as any)._generate(messages, options, runManager);
      }
    }

    const cpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-cycle-cp-'));
    let workdir = '';
    try {
      const wrappedLlm = {
        provider: 'local-heuristic' as const,
        modelName: 'drifted-ui-gen',
        model: new DriftedUiGenModel({}),
      };
      const graph1 = new SpecToPrGraph(wrappedLlm, {
        checkpointDir: cpDir,
        actionTimeoutMs: 1_000,
      });

      const threadId = `sh008-${Date.now()}`;
      const started = await graph1.start(
        {
          ticket: fs.readFileSync(path.resolve(process.cwd(), 'stories/sample-ticket.md'), 'utf-8'),
          spec: fs.readFileSync(path.resolve(process.cwd(), 'stories/sample-openapi.yaml'), 'utf-8'),
          apiUrl: baseUrl,
          uiUrl: baseUrl,
          pages: ['/'],
          repo: process.cwd(),
          dryRun: true,
        },
        threadId,
      );
      workdir = started.workdir;

      // Verify cyclic execution: executor failed -> fixer repaired -> executor re-ran -> passed -> interruptBefore openPr
      expect(started.paused).toBe(true);
      expect(started.passed).toBe(true);
      expect(started.supervisorTrace).toEqual([
        'planner',
        'apiGenerator',
        'uiGenerator',
        'executor',
        'fixer',
        'executor',
        'review',
      ]);
      expect(started.reviewPayload?.changesByFixer).toContain('.stale-search-buses-btn');
      expect(started.reviewPayload?.changesByFixer).toContain("getByRole('button', { name: 'Search Buses' })");

      // Resume from a brand-new SpecToPrGraph instance reading the persisted FileCheckpointSaver
      const graph2 = new SpecToPrGraph(baseLlm, { checkpointDir: cpDir });
      const resumed = await graph2.resume(threadId, 'yes');
      expect(resumed.paused).toBe(false);
      expect(resumed.approved).toBe(true);
      expect(resumed.prUrl).toBe('dry-run://pr-skipped');
    } finally {
      server.close();
      if (workdir && fs.existsSync(workdir)) {
        fs.rmSync(workdir, { recursive: true, force: true });
      }
      fs.rmSync(cpDir, { recursive: true, force: true });
    }
  });

  test('SH-009 | JiraClient formats Atlassian Document Format (ADF) tickets cleanly', () => {
    const md = formatJiraIssueMarkdown({
      key: 'QA-402',
      fields: {
        summary: 'Search buses endpoint validation',
        description: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'Return HTTP 200 with buses array.' }],
            },
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'Return HTTP 400 when parameters are missing.' }],
            },
          ],
        },
      },
    });

    expect(md).toContain('# Ticket QA-402: Search buses endpoint validation');
    expect(md).toContain('Return HTTP 200 with buses array.');
    expect(md).toContain('Return HTTP 400 when parameters are missing.');
  });

  test('SH-010 | ReportHealer extracts broken locator from results.json + error-context.md and writes PR diff', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-heal-'));
    const outDir = path.join(tmpDir, 'agent-out');
    const brokenSpec = path.join(tmpDir, 'broken.spec.ts');
    const errorCtx = path.join(tmpDir, 'error-context.md');
    const resultsJson = path.join(tmpDir, 'results.json');

    try {
      fs.writeFileSync(
        brokenSpec,
        [
          `import { test } from '@playwright/test';`,
          `test('click search', async ({ page }) => {`,
          `  await page.locator('.stale-search-btn').click();`,
          `});`,
        ].join('\n'),
        'utf-8',
      );

      fs.writeFileSync(
        errorCtx,
        [
          `# Page snapshot`,
          ``,
          `\`\`\`yaml`,
          `- main [ref=e2]:`,
          `  - textbox "Source City" [ref=e3]`,
          `  - button "Search Buses" [ref=e4]`,
          `\`\`\``,
        ].join('\n'),
        'utf-8',
      );

      fs.writeFileSync(
        resultsJson,
        JSON.stringify({
          suites: [
            {
              specs: [
                {
                  title: 'click search',
                  file: brokenSpec,
                  line: 2,
                  tests: [
                    {
                      status: 'unexpected',
                      results: [
                        {
                          status: 'timedOut',
                          errors: [
                            {
                              message: "TimeoutError: locator.click: Timeout 5000ms exceeded.\nCall log:\n  - waiting for locator('.stale-search-btn')",
                              location: { file: brokenSpec, line: 3, column: 46 },
                            },
                          ],
                          attachments: [{ name: 'error-context', path: errorCtx }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }),
        'utf-8',
      );

      const summary = await healFromPlaywrightReport({
        reportPath: resultsJson,
        apply: false,
        provider: 'local-heuristic',
        outputDir: outDir,
      });

      expect(summary.failuresFound).toBe(1);
      expect(summary.locatorFailuresDetected).toBe(1);
      expect(summary.healedCount).toBe(1);
      expect(summary.diffs).toHaveLength(1);
      expect(summary.diffs[0].unifiedDiff).toContain("-  await page.locator('.stale-search-btn').click();");
      expect(summary.diffs[0].unifiedDiff).toContain("+  await page.getByRole('button', { name: 'Search Buses' }).click();");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
