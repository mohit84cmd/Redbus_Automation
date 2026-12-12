import * as path from 'path';
import { chromium } from '@playwright/test';
import { MockApiManager } from '../../../tests/utils/MockApiManager';
import { GenerateAndFreezeGraph } from '../graphs/GenerateAndFreezeGraph';
import { resolveLLM } from '../llm/LLMProvider';
import { DashboardRenderer } from '../metrics/DashboardRenderer';
import { MetricsCollector } from '../metrics/MetricsCollector';
import { SelfHealingPage } from '../playwright/SelfHealingPage';
import { EvaluationMetrics, LLMProviderName, UserStoryInput } from '../types';

export interface BenchmarkOptions {
  provider?: LLMProviderName;
  model?: string;
  outputDir?: string;
  verifyFrozen?: boolean;
}

export const DEFAULT_USER_STORIES: UserStoryInput[] = [
  {
    id: 'story-redbus-search',
    title: 'RedBus Bus Search Flow',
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
  },
  {
    id: 'story-redbus-filter',
    title: 'RedBus Results Filter and Sort Flow',
    startUrl: 'https://www.redbus.in/bus-tickets',
    mockMode: true,
    tags: ['@sanity', '@frozen'],
    story: [
      'Check the AC checkbox.',
      'Check the Sleeper checkbox.',
      'Click the Price button.',
      'Verify "View Seats" is visible.',
    ].join('\n'),
  },
];

export async function runEvaluationBenchmark(
  options: BenchmarkOptions = {},
): Promise<{
  metrics: EvaluationMetrics;
  metricsJsonPath: string;
  reportMdPath: string;
  dashboardHtmlPath: string;
}> {
  const llm = resolveLLM(options.provider, options.model);
  const outputDir = options.outputDir ?? path.resolve(process.cwd(), 'agent-results');
  const collector = new MetricsCollector(llm.provider, llm.modelName, outputDir);
  const verifyFrozen = options.verifyFrozen ?? true;

  const browser = await chromium.launch({ headless: true });

  try {
    // ── Part 1: Self-Healing Benchmark (5 broken locators + 1 primary check) ─
    const healContext = await browser.newContext();
    await MockApiManager.injectFullMockSuite(healContext);
    const healPageRaw = await healContext.newPage();
    const healing = new SelfHealingPage(healPageRaw, {
      llm,
      metricsCollector: collector,
      outputDir,
      primaryTimeoutMs: 800,
    });

    await healPageRaw.goto('https://www.redbus.in', { waitUntil: 'domcontentloaded' });

    // Broken locator #1: Drifted CSS class for Source input
    await healing.fill('.sc-broken-source-input', 'Mumbai', {
      intent: 'Enter source city in From input field',
    });

    // Broken locator #2: Renamed legacy ID for Destination input
    await healing.fill('input#stale_dest_field', 'Pune', {
      intent: 'Enter destination city in To input field',
    });

    // Broken locator #3: Hashed CSS-module class changed on Search button
    await healing.click('.searchButtonWrapper___OLD999', {
      intent: 'Click Search buses submit button',
    });

    await healPageRaw.waitForURL(/bus-tickets/i, { timeout: 5_000 }).catch(() => {});

    // Broken locator #4: Legacy class on AC filter checkbox
    await healing.check('input.legacy-ac-filter', {
      intent: 'Check AC bus filter checkbox',
    });

    // Healthy primary check (contrast primary latency vs healing latency)
    await healing.check('input[aria-label="Sleeper"]', {
      intent: 'Check Sleeper bus filter checkbox',
    });

    // Broken locator #5: Drifted hashed button class on View Seats
    await healing.click('button.viewSeats___DEAD01', {
      intent: 'Click View Seats button',
    });

    await healContext.close();

    // ── Part 2: Generate-Then-Freeze Benchmark ───────────────────────────────
    const generator = new GenerateAndFreezeGraph({
      llm,
      frozenOutDir: path.resolve(process.cwd(), 'tests/specs/frozen'),
      verifyFrozen,
    });

    for (const story of DEFAULT_USER_STORIES) {
      const exploreContext = await browser.newContext();
      const explorePage = await exploreContext.newPage();
      const result = await generator.exploreAndFreeze(explorePage, story);
      collector.recordExplorationResult(result);
      await exploreContext.close();
    }
  } finally {
    await browser.close();
  }

  const { metrics, metricsJsonPath, reportMdPath } = collector.saveArtifacts();
  const dashboardHtmlPath = DashboardRenderer.writeDashboard(
    metrics,
    collector.getPrDiffs(),
    outputDir,
  );

  return {
    metrics,
    metricsJsonPath,
    reportMdPath,
    dashboardHtmlPath,
  };
}
