import * as fs from 'fs';
import * as path from 'path';
import { chromium } from '@playwright/test';
import { SelfHealingGraph } from '../graphs/SelfHealingGraph';
import { addTokenUsage, emptyTokenUsage, resolveLLM } from '../llm/LLMProvider';
import {
  CalibrationDisagreement,
  CalibrationLabel,
  CalibrationResult,
  LLMProviderName,
} from '../types';

export interface CalibrationOptions {
  labelsPath?: string;
  thresholdPercent?: number;
  provider?: LLMProviderName;
  model?: string;
}

export function loadCalibrationLabels(labelsPath: string): CalibrationLabel[] {
  const absPath = path.resolve(process.cwd(), labelsPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Calibration dataset not found: ${absPath}`);
  }
  return fs
    .readFileSync(absPath, 'utf-8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CalibrationLabel);
}

export async function runCalibration(options: CalibrationOptions = {}): Promise<CalibrationResult> {
  const start = Date.now();
  const labelsPath = options.labelsPath ?? 'stories/healing_calibration.jsonl';
  const thresholdPercent = options.thresholdPercent ?? 80;
  const labels = loadCalibrationLabels(labelsPath);
  const llm = resolveLLM(options.provider, options.model);
  const graph = new SelfHealingGraph({ llm, maxAttempts: 1 });

  const browser = await chromium.launch({ headless: true });
  let totalTokens = emptyTokenUsage();
  const disagreements: CalibrationDisagreement[] = [];
  let agreedCases = 0;

  try {
    const context = await browser.newContext();
    const page = await context.newPage();

    for (const item of labels) {
      await page.setContent(`<!DOCTYPE html><html><body>${item.html}</body></html>`, {
        waitUntil: 'domcontentloaded',
      });

      const res = await graph.heal(page, {
        brokenSelector: item.brokenSelector,
        action: item.action,
        actionValue: item.actionValue,
        intent: item.intent,
        errorMessage: 'Calibration test primary locator timeout',
      });

      totalTokens = addTokenUsage(totalTokens, res.tokenUsage);

      let actualOutcome: 'matched' | 'not_found' | 'ambiguous';
      if (res.healed && res.actionSucceeded) {
        actualOutcome = 'matched';
      } else if ((res.error ?? '').toLowerCase().includes('ambiguous')) {
        actualOutcome = 'ambiguous';
      } else {
        actualOutcome = 'not_found';
      }

      let matchesExpectation = actualOutcome === item.expectedOutcome;
      if (matchesExpectation && item.expectedOutcome === 'matched' && item.expectedAccessibleName) {
        const locatorText = `${res.healedLocatorCode ?? ''} ${res.rationale}`.toLowerCase();
        if (!locatorText.includes(item.expectedAccessibleName.toLowerCase())) {
          matchesExpectation = false;
        }
      }

      if (matchesExpectation) {
        agreedCases++;
      } else {
        disagreements.push({
          id: item.id,
          description: item.description,
          expectedOutcome: item.expectedOutcome,
          actualOutcome,
          details: res.healedLocatorCode
            ? `Healed to ${res.healedLocatorCode} (${res.rationale})`
            : res.error || res.rationale,
        });
      }
    }

    await context.close();
  } finally {
    await browser.close();
  }

  const totalCases = labels.length;
  const agreementPercent =
    totalCases > 0 ? Number(((agreedCases / totalCases) * 100).toFixed(1)) : 0;

  return {
    totalCases,
    agreedCases,
    agreementPercent,
    thresholdPercent,
    passed: agreementPercent >= thresholdPercent,
    provider: llm.provider,
    model: llm.modelName,
    tokenUsage: totalTokens,
    durationMs: Date.now() - start,
    disagreements,
  };
}
