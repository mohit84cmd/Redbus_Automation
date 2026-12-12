import * as path from 'path';
import { expect, Page } from '@playwright/test';
import { SelfHealingGraph } from '../graphs/SelfHealingGraph';
import { resolveLLM, ResolvedLLM } from '../llm/LLMProvider';
import { MetricsCollector } from '../metrics/MetricsCollector';
import { HealingResult, LLMProviderName, LocatorActionType } from '../types';

export interface HealingActionOptions {
  /** Human-readable intent to guide the LLM when the primary locator fails */
  intent?: string;
  /** Primary locator timeout before triggering Accessibility-Tree fallback (default: 2500ms) */
  timeoutMs?: number;
  /** Optional explicit source file path for PR diff generation */
  sourceFile?: string;
  /** Optional explicit 1-based line number for PR diff generation */
  sourceLine?: number;
}

export interface SelfHealingPageConfig {
  provider?: LLMProviderName;
  model?: string;
  llm?: ResolvedLLM;
  metricsCollector?: MetricsCollector;
  outputDir?: string;
  primaryTimeoutMs?: number;
  maxAttempts?: number;
}

function inferCallerLocation(): { file?: string; line?: number } {
  const stack = new Error().stack;
  if (!stack) return {};
  const lines = stack.split('\n').slice(1);
  for (const frame of lines) {
    if (
      frame.includes('SelfHealingPage') ||
      frame.includes('node_modules') ||
      frame.includes('node:internal')
    ) {
      continue;
    }
    const match =
      frame.match(/\(([^():]+\.ts):(\d+):(\d+)\)/) ||
      frame.match(/at\s+([^():\s]+\.ts):(\d+):(\d+)/);
    if (match) {
      return {
        file: path.relative(process.cwd(), match[1]),
        line: Number(match[2]),
      };
    }
  }
  return {};
}

export class SelfHealingPage {
  readonly page: Page;
  private readonly llm: ResolvedLLM;
  private readonly graph: SelfHealingGraph;
  private readonly metrics: MetricsCollector;
  private readonly primaryTimeoutMs: number;
  private readonly healingLog: HealingResult[] = [];

  constructor(page: Page, config: SelfHealingPageConfig = {}) {
    this.page = page;
    this.llm = config.llm ?? resolveLLM(config.provider, config.model);
    const outputDir = config.outputDir ?? path.resolve(process.cwd(), 'agent-results');
    this.metrics =
      config.metricsCollector ?? new MetricsCollector(this.llm.provider, this.llm.modelName, outputDir);
    this.primaryTimeoutMs = config.primaryTimeoutMs ?? 2_500;
    this.graph = new SelfHealingGraph({
      llm: this.llm,
      maxAttempts: config.maxAttempts ?? 2,
      outputDir,
    });
  }

  getMetricsCollector(): MetricsCollector {
    return this.metrics;
  }

  getHealingHistory(): HealingResult[] {
    return [...this.healingLog];
  }

  async click(selector: string, opts?: HealingActionOptions): Promise<HealingResult | null> {
    return this.runWithHealing(selector, 'click', undefined, opts);
  }

  async fill(
    selector: string,
    value: string,
    opts?: HealingActionOptions,
  ): Promise<HealingResult | null> {
    return this.runWithHealing(selector, 'fill', value, opts);
  }

  async check(selector: string, opts?: HealingActionOptions): Promise<HealingResult | null> {
    return this.runWithHealing(selector, 'check', undefined, opts);
  }

  async selectOption(
    selector: string,
    value: string,
    opts?: HealingActionOptions,
  ): Promise<HealingResult | null> {
    return this.runWithHealing(selector, 'selectOption', value, opts);
  }

  async hover(selector: string, opts?: HealingActionOptions): Promise<HealingResult | null> {
    return this.runWithHealing(selector, 'hover', undefined, opts);
  }

  async press(
    selector: string,
    key: string,
    opts?: HealingActionOptions,
  ): Promise<HealingResult | null> {
    return this.runWithHealing(selector, 'press', key, opts);
  }

  async assertVisible(selector: string, opts?: HealingActionOptions): Promise<HealingResult | null> {
    return this.runWithHealing(selector, 'assertVisible', undefined, opts);
  }

  async assertText(
    selector: string,
    expectedText: string,
    opts?: HealingActionOptions,
  ): Promise<HealingResult | null> {
    return this.runWithHealing(selector, 'assertText', expectedText, opts);
  }

  private async runWithHealing(
    selector: string,
    action: LocatorActionType,
    actionValue: string | undefined,
    opts: HealingActionOptions = {},
  ): Promise<HealingResult | null> {
    const caller = inferCallerLocation();
    const timeout = opts.timeoutMs ?? this.primaryTimeoutMs;
    const primaryStart = Date.now();

    try {
      const target = this.page.locator(selector).first();
      switch (action) {
        case 'click':
          await target.click({ timeout });
          break;
        case 'fill':
          await target.fill(actionValue ?? '', { timeout });
          break;
        case 'check':
          await target.check({ timeout });
          break;
        case 'uncheck':
          await target.uncheck({ timeout });
          break;
        case 'selectOption':
          await target.selectOption(actionValue ?? '', { timeout });
          break;
        case 'hover':
          await target.hover({ timeout });
          break;
        case 'press':
          await target.press(actionValue ?? 'Enter', { timeout });
          break;
        case 'waitFor':
          await target.waitFor({ state: 'visible', timeout });
          break;
        case 'assertVisible':
          await expect(target).toBeVisible({ timeout });
          break;
        case 'assertText':
          await expect(target).toContainText(actionValue ?? '', { timeout });
          break;
      }

      this.metrics.recordPrimarySuccess(selector, Date.now() - primaryStart);
      return null;
    } catch (primaryErr) {
      const primaryLatencyMs = Date.now() - primaryStart;
      const errMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);

      const result = await this.graph.heal(
        this.page,
        {
          brokenSelector: selector,
          action,
          actionValue,
          intent: opts.intent,
          errorMessage: errMsg,
          sourceFile: opts.sourceFile ?? caller.file,
          sourceLine: opts.sourceLine ?? caller.line,
        },
        primaryLatencyMs,
      );

      this.healingLog.push(result);
      this.metrics.recordHealingResult(result);

      if (!result.healed || !result.actionSucceeded) {
        throw new Error(
          `[SelfHealingPage] Primary locator "${selector}" failed and Accessibility-Tree healing could not recover: ${result.error ?? errMsg}`,
        );
      }

      return result;
    }
  }
}
