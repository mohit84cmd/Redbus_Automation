import * as fs from 'fs';
import * as path from 'path';
import { addTokenUsage, emptyTokenUsage } from '../llm/LLMProvider';
import {
  EvaluationMetrics,
  ExplorationResult,
  HealingResult,
  LLMProviderName,
  MetricEventRecord,
  PullRequestDiff,
} from '../types';

export class MetricsCollector {
  private readonly runId: string;
  private readonly startedAt: number;
  private readonly provider: LLMProviderName;
  private readonly model: string;
  private readonly outputDir: string;

  private records: MetricEventRecord[] = [];
  private healingResults: HealingResult[] = [];
  private explorationResults: ExplorationResult[] = [];
  private prDiffs: PullRequestDiff[] = [];

  private primaryChecks = 0;
  private primarySuccesses = 0;
  private primaryLatencies: number[] = [];

  constructor(
    provider: LLMProviderName,
    model: string,
    outputDir = path.resolve(process.cwd(), 'agent-results'),
  ) {
    this.runId = `run-${Date.now()}`;
    this.startedAt = Date.now();
    this.provider = provider;
    this.model = model;
    this.outputDir = outputDir;
  }

  recordPrimarySuccess(selector: string, latencyMs: number): void {
    this.primaryChecks++;
    this.primarySuccesses++;
    this.primaryLatencies.push(latencyMs);

    this.records.push({
      id: `primary-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      kind: 'primary_ok',
      label: selector,
      success: true,
      latencyMs,
      tokenUsage: emptyTokenUsage(),
      provider: this.provider,
      model: this.model,
    });
  }

  recordHealingResult(result: HealingResult): void {
    this.primaryChecks++;
    this.primaryLatencies.push(result.primaryLatencyMs);
    this.healingResults.push(result);

    if (result.prDiff) {
      this.prDiffs.push(result.prDiff);
    }

    this.records.push({
      id: result.attemptId,
      timestamp: new Date().toISOString(),
      kind: 'healing',
      label: `${result.brokenSelector} -> ${result.healedLocatorCode ?? 'UNHEALED'}`,
      success: result.healed && result.actionSucceeded,
      latencyMs: result.healingLatencyMs,
      tokenUsage: result.tokenUsage,
      provider: result.provider,
      model: result.model,
      details: {
        brokenSelector: result.brokenSelector,
        healedLocatorCode: result.healedLocatorCode,
        targetRef: result.targetRef,
        confidence: result.confidence,
        verifiedUniqueMatch: result.verifiedUniqueMatch,
        attempts: result.attempts,
      },
    });
  }

  recordExplorationResult(result: ExplorationResult): void {
    this.explorationResults.push(result);

    this.records.push({
      id: `explore-${result.storyId}-${Date.now()}`,
      timestamp: new Date().toISOString(),
      kind: 'explore_freeze',
      label: `${result.storyId}: ${result.title}`,
      success: result.success,
      latencyMs: result.exploreLatencyMs,
      tokenUsage: result.tokenUsage,
      provider: result.provider,
      model: result.model,
      details: {
        stepsGenerated: result.steps.length,
        frozenSpecPath: result.frozenSpecPath,
      },
    });

    if (typeof result.frozenReplayLatencyMs === 'number') {
      this.records.push({
        id: `replay-${result.storyId}-${Date.now()}`,
        timestamp: new Date().toISOString(),
        kind: 'frozen_replay',
        label: `${result.storyId} (frozen deterministic replay)`,
        success: Boolean(result.frozenReplayPassed),
        latencyMs: result.frozenReplayLatencyMs,
        tokenUsage: emptyTokenUsage(),
        provider: result.provider,
        model: result.model,
        details: {
          speedupFactor: result.speedupFactor,
        },
      });
    }
  }

  getPrDiffs(): PullRequestDiff[] {
    return this.prDiffs;
  }

  getHealingResults(): HealingResult[] {
    return this.healingResults;
  }

  getExplorationResults(): ExplorationResult[] {
    return this.explorationResults;
  }

  computeMetrics(): EvaluationMetrics {
    const totalHealingAttempts = this.healingResults.length;
    const successfulHeals = this.healingResults.filter((r) => r.healed).length;
    const verifiedActions = this.healingResults.filter((r) => r.actionSucceeded).length;
    const failedHeals = totalHealingAttempts - successfulHeals;
    const accuracyPercent =
      totalHealingAttempts > 0
        ? Number(((verifiedActions / totalHealingAttempts) * 100).toFixed(1))
        : 100;

    const avgPrimaryLatencyMs = avg(this.primaryLatencies);
    const avgHealingLatencyMs = avg(this.healingResults.map((r) => r.healingLatencyMs));

    const storiesExplored = this.explorationResults.length;
    const storiesFrozen = this.explorationResults.filter((r) => Boolean(r.frozenSpecPath)).length;
    const totalStepsGenerated = this.explorationResults.reduce((acc, r) => acc + r.steps.length, 0);
    const replayRuns = this.explorationResults.filter(
      (r) => typeof r.frozenReplayLatencyMs === 'number',
    );
    const frozenReplayAttempts = replayRuns.length;
    const frozenReplayPassed = replayRuns.filter((r) => r.frozenReplayPassed).length;
    const avgExploreLatencyMs = avg(this.explorationResults.map((r) => r.exploreLatencyMs));
    const avgFrozenReplayLatencyMs = avg(
      replayRuns.map((r) => r.frozenReplayLatencyMs ?? 0),
    );
    const speedupFactor =
      avgFrozenReplayLatencyMs > 0
        ? Number((avgExploreLatencyMs / avgFrozenReplayLatencyMs).toFixed(2))
        : 0;

    let totalTokens = emptyTokenUsage();
    for (const rec of this.records) {
      totalTokens = addTokenUsage(totalTokens, rec.tokenUsage);
    }

    return {
      runId: this.runId,
      timestamp: new Date().toISOString(),
      provider: this.provider,
      model: this.model,
      healing: {
        totalPrimaryChecks: this.primaryChecks,
        primarySuccesses: this.primarySuccesses,
        totalHealingAttempts,
        successfulHeals,
        verifiedActions,
        failedHeals,
        accuracyPercent,
        avgPrimaryLatencyMs,
        avgHealingLatencyMs,
      },
      generation: {
        storiesExplored,
        storiesFrozen,
        totalStepsGenerated,
        frozenReplayAttempts,
        frozenReplayPassed,
        avgExploreLatencyMs,
        avgFrozenReplayLatencyMs,
        speedupFactor,
      },
      tokens: totalTokens,
      totalExecutionLatencyMs: Date.now() - this.startedAt,
      prDiffsCount: this.prDiffs.length,
      records: this.records,
    };
  }

  saveArtifacts(): {
    metrics: EvaluationMetrics;
    metricsJsonPath: string;
    reportMdPath: string;
  } {
    const metrics = this.computeMetrics();
    fs.mkdirSync(this.outputDir, { recursive: true });

    const metricsJsonPath = path.join(this.outputDir, 'metrics.json');
    fs.writeFileSync(
      metricsJsonPath,
      JSON.stringify({ metrics, prDiffs: this.prDiffs }, null, 2),
      'utf-8',
    );

    const reportMdPath = path.join(this.outputDir, 'report.md');
    fs.writeFileSync(reportMdPath, this.formatMarkdownReport(metrics), 'utf-8');

    const prDiffsPath = path.join(this.outputDir, 'pr-diffs.md');
    const prContent =
      this.prDiffs.length > 0
        ? `# Pull Request Self-Healing Locator Diffs (${this.runId})\n\n` +
          this.prDiffs.map((d) => d.prMarkdown).join('\n')
        : `# Pull Request Self-Healing Locator Diffs (${this.runId})\n\nNo locator diffs logged in this run.\n`;
    fs.writeFileSync(prDiffsPath, prContent, 'utf-8');

    return { metrics, metricsJsonPath, reportMdPath };
  }

  formatMarkdownReport(m: EvaluationMetrics): string {
    const lines = [
      `# 🤖 Self-Healing AI Test Harness — Evaluation Report`,
      ``,
      `- **Run ID**: \`${m.runId}\``,
      `- **Timestamp**: ${m.timestamp}`,
      `- **LLM Provider / Model**: \`${m.provider}\` / \`${m.model}\``,
      `- **Total Harness Execution Latency**: ${m.totalExecutionLatencyMs} ms`,
      ``,
      `## 1. Accessibility-Tree Self-Healing Metrics`,
      `| Metric | Value |`,
      `| --- | --- |`,
      `| Primary Locator Checks | ${m.healing.totalPrimaryChecks} |`,
      `| Healing Triggered | ${m.healing.totalHealingAttempts} |`,
      `| Successful Runtime Heals | ${m.healing.successfulHeals} |`,
      `| Verified Browser Actions | ${m.healing.verifiedActions} |`,
      `| **Locator Healing Accuracy** | **${m.healing.accuracyPercent}%** |`,
      `| Avg Primary Check Latency | ${m.healing.avgPrimaryLatencyMs} ms |`,
      `| Avg Healing LLM+DOM Latency | ${m.healing.avgHealingLatencyMs} ms |`,
      `| Pull-Request Diffs Logged | ${m.prDiffsCount} |`,
      ``,
      `## 2. Generate-Then-Freeze Metrics`,
      `| Metric | Value |`,
      `| --- | --- |`,
      `| User Stories Explored | ${m.generation.storiesExplored} |`,
      `| Frozen Specs Generated | ${m.generation.storiesFrozen} |`,
      `| Total Deterministic Steps | ${m.generation.totalStepsGenerated} |`,
      `| Frozen Replay Pass Rate | ${m.generation.frozenReplayPassed}/${m.generation.frozenReplayAttempts} |`,
      `| Avg Exploration Latency | ${m.generation.avgExploreLatencyMs} ms |`,
      `| Avg Frozen Replay Latency | ${m.generation.avgFrozenReplayLatencyMs} ms |`,
      `| CI Speedup Factor | ${m.generation.speedupFactor}x |`,
      ``,
      `## 3. Token Usage & Cost`,
      `| Metric | Value |`,
      `| --- | --- |`,
      `| Prompt Tokens | ${m.tokens.promptTokens} |`,
      `| Completion Tokens | ${m.tokens.completionTokens} |`,
      `| Total Tokens | ${m.tokens.totalTokens} |`,
      `| Estimated Cost (USD) | \$${m.tokens.estimatedCostUsd.toFixed(6)} |`,
      ``,
    ];

    if (this.prDiffs.length > 0) {
      lines.push(`## 4. Logged Pull-Request Locator Diffs`);
      for (const diff of this.prDiffs) {
        lines.push(diff.prMarkdown);
      }
    }

    return lines.join('\n');
  }
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  return Math.round(nums.reduce((a, b) => a + b, 0) / nums.length);
}
