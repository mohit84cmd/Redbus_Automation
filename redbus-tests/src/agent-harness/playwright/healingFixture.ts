import { test as base, expect } from '@playwright/test';
import { resolveLLM } from '../llm/LLMProvider';
import { DashboardRenderer } from '../metrics/DashboardRenderer';
import { MetricsCollector } from '../metrics/MetricsCollector';
import { LLMProviderName } from '../types';
import { SelfHealingPage } from './SelfHealingPage';

export type HealingFixtures = {
  llmProvider?: LLMProviderName;
  agentMetrics: MetricsCollector;
  healingPage: SelfHealingPage;
};

export const test = base.extend<HealingFixtures>({
  llmProvider: [undefined, { option: true }],

  agentMetrics: async ({ llmProvider }, use) => {
    const llm = resolveLLM(llmProvider);
    const collector = new MetricsCollector(llm.provider, llm.modelName);
    await use(collector);
    const { metrics } = collector.saveArtifacts();
    DashboardRenderer.writeDashboard(metrics, collector.getPrDiffs());
  },

  healingPage: async ({ page, agentMetrics, llmProvider }, use) => {
    const healing = new SelfHealingPage(page, {
      provider: llmProvider,
      metricsCollector: agentMetrics,
      primaryTimeoutMs: 1_500,
    });
    await use(healing);
  },
});

export { expect };
