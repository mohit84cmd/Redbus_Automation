import * as fs from 'fs';
import * as path from 'path';
import { EvaluationMetrics, PullRequestDiff } from '../types';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class DashboardRenderer {
  static renderHtml(metrics: EvaluationMetrics, prDiffs: PullRequestDiff[]): string {
    const recordsRows = metrics.records
      .map((r) => {
        const badgeClass = r.success ? 'badge-pass' : 'badge-fail';
        const statusText = r.success ? 'PASS' : 'FAIL';
        return `<tr>
          <td><code>${escapeHtml(r.kind)}</code></td>
          <td>${escapeHtml(r.label)}</td>
          <td><span class="badge ${badgeClass}">${statusText}</span></td>
          <td>${r.latencyMs} ms</td>
          <td>${r.tokenUsage.totalTokens.toLocaleString()}</td>
          <td>$${r.tokenUsage.estimatedCostUsd.toFixed(6)}</td>
        </tr>`;
      })
      .join('\n');

    const diffCards =
      prDiffs.length === 0
        ? `<div class="empty">No PR locator diffs logged in this run.</div>`
        : prDiffs
            .map(
              (d) => `<div class="diff-card">
                <div class="diff-header">
                  <strong>${escapeHtml(d.filePath)}${d.line ? `:${d.line}` : ''}</strong>
                  <span class="badge badge-info">Confidence: ${Math.round(d.confidence * 100)}%</span>
                </div>
                <p class="rationale">${escapeHtml(d.rationale)}</p>
                <pre class="diff-pre">${escapeHtml(d.unifiedDiff)}</pre>
              </div>`,
            )
            .join('\n');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Self-Healing Playwright + LangGraph Evaluation Dashboard</title>
  <style>
    :root {
      --bg: #0f172a;
      --panel: #1e293b;
      --border: #334155;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --green: #22c55e;
      --red: #ef4444;
      --amber: #f59e0b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .container { max-width: 1180px; margin: 0 auto; }
    header {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      flex-wrap: wrap;
      gap: 12px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 16px;
      margin-bottom: 24px;
    }
    h1 { margin: 0; font-size: 1.5rem; }
    .meta { color: var(--muted); font-size: 0.9rem; }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 16px;
      margin-bottom: 24px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
    }
    .card .label { color: var(--muted); font-size: 0.82rem; text-transform: uppercase; letter-spacing: 0.04em; }
    .card .value { font-size: 1.8rem; font-weight: 700; margin-top: 6px; color: var(--accent); }
    .card .sub { color: var(--muted); font-size: 0.85rem; margin-top: 4px; }
    section { margin-bottom: 28px; }
    h2 { font-size: 1.15rem; margin: 0 0 12px 0; }
    table {
      width: 100%;
      border-collapse: collapse;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
    }
    th, td {
      text-align: left;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
      font-size: 0.9rem;
    }
    th { background: #162032; color: var(--muted); font-weight: 600; }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 600;
    }
    .badge-pass { background: rgba(34, 197, 94, 0.16); color: var(--green); }
    .badge-fail { background: rgba(239, 68, 68, 0.16); color: var(--red); }
    .badge-info { background: rgba(56, 189, 248, 0.16); color: var(--accent); }
    .diff-card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
      margin-bottom: 14px;
    }
    .diff-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 8px;
    }
    .rationale { margin: 0 0 10px 0; color: var(--muted); font-size: 0.9rem; }
    .diff-pre {
      margin: 0;
      padding: 12px;
      background: #0b1220;
      border: 1px solid var(--border);
      border-radius: 6px;
      overflow-x: auto;
      font-size: 0.84rem;
      color: #cbd5e1;
    }
    .empty { color: var(--muted); padding: 16px; background: var(--panel); border-radius: 8px; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>Self-Healing AI Test Harness — Evaluation Dashboard</h1>
        <div class="meta">Run ID: <code>${escapeHtml(metrics.runId)}</code> • Provider: <code>${escapeHtml(metrics.provider)}/${escapeHtml(metrics.model)}</code></div>
      </div>
      <div class="meta">Generated: ${escapeHtml(metrics.timestamp)}</div>
    </header>

    <div class="grid">
      <div class="card">
        <div class="label">Locator Healing Accuracy</div>
        <div class="value">${metrics.healing.accuracyPercent}%</div>
        <div class="sub">${metrics.healing.verifiedActions}/${metrics.healing.totalHealingAttempts} healed &amp; verified</div>
      </div>
      <div class="card">
        <div class="label">Token Usage (Run Total)</div>
        <div class="value">${metrics.tokens.totalTokens.toLocaleString()}</div>
        <div class="sub">${metrics.tokens.promptTokens} in / ${metrics.tokens.completionTokens} out ($${metrics.tokens.estimatedCostUsd.toFixed(5)})</div>
      </div>
      <div class="card">
        <div class="label">Avg / P95 Healing Latency</div>
        <div class="value">${metrics.healing.avgHealingLatencyMs} ms</div>
        <div class="sub">P95: ${metrics.healing.p95HealingLatencyMs} ms • Primary avg: ${metrics.healing.avgPrimaryLatencyMs} ms</div>
      </div>
      <div class="card">
        <div class="label">Generate-Then-Freeze</div>
        <div class="value">${metrics.generation.storiesFrozen} frozen</div>
        <div class="sub">${metrics.generation.totalStepsGenerated} steps • Replay: ${metrics.generation.frozenReplayPassed}/${metrics.generation.frozenReplayAttempts} (${metrics.generation.speedupFactor}x)</div>
      </div>
    </div>

    ${
      metrics.qualityGates
        ? `<section>
      <h2>CI Quality Gates <span class="badge ${metrics.qualityGates.passed ? 'badge-pass' : 'badge-fail'}">${metrics.qualityGates.passed ? 'PASS' : 'FAIL'}</span></h2>
      <table>
        <thead>
          <tr><th>Gate</th><th>Actual</th><th>Threshold</th><th>Status</th></tr>
        </thead>
        <tbody>
          ${metrics.qualityGates.checks
            .map(
              (c) =>
                `<tr><td>${escapeHtml(c.name)}</td><td>${c.actual}</td><td>${escapeHtml(c.threshold)}</td><td><span class="badge ${c.passed ? 'badge-pass' : 'badge-fail'}">${c.passed ? 'PASS' : 'FAIL'}</span></td></tr>`,
            )
            .join('\n')}
        </tbody>
      </table>
    </section>`
        : ''
    }

    <section>
      <h2>Execution &amp; Telemetry Log</h2>
      <table>
        <thead>
          <tr>
            <th>Stage</th>
            <th>Target / Story</th>
            <th>Status</th>
            <th>Latency</th>
            <th>Tokens</th>
            <th>Est. Cost</th>
          </tr>
        </thead>
        <tbody>
          ${recordsRows || '<tr><td colspan="6">No telemetry records captured.</td></tr>'}
        </tbody>
      </table>
    </section>

    <section>
      <h2>Pull-Request Locator Diffs (${prDiffs.length})</h2>
      ${diffCards}
    </section>
  </div>
</body>
</html>`;
  }

  static writeDashboard(
    metrics: EvaluationMetrics,
    prDiffs: PullRequestDiff[],
    outputDir = path.resolve(process.cwd(), 'agent-results'),
  ): string {
    fs.mkdirSync(outputDir, { recursive: true });
    const outPath = path.join(outputDir, 'dashboard.html');
    fs.writeFileSync(outPath, this.renderHtml(metrics, prDiffs), 'utf-8');
    return outPath;
  }
}
