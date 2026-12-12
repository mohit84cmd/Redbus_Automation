import { test as base, expect } from '@playwright/test';
import { resolveLLM } from '../llm/LLMProvider';
import { DashboardRenderer } from '../metrics/DashboardRenderer';
import { MetricsCollector } from '../metrics/MetricsCollector';
import { SelfHealingPage } from './SelfHealingPage';

export type HealingFixtures = {
  agentMetrics: MetricsCollector;
  healingPage: SelfHealingPage;
};

export const test = base.extend<HealingFixtures>({
  agentMetrics: async ({}, use) => {
    const llm = resolveLLM();
    const collector = new MetricsCollector(llm.provider, llm.modelName);
    await use(collector);
    const { metrics } = collector.saveArtifacts();
    DashboardRenderer.writeDashboard(metrics, collector.getPrDiffs());
  },

  healingPage: async ({ page, agentMetrics }, use) => {
    const healing = new SelfHealingPage(page, {
      metricsCollector: agentMetrics,
      primaryTimeoutMs: 1_500,
    });
    await use(healing);
  },
});

export { expect };
