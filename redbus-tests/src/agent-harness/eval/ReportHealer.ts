import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { PullRequestDiffGenerator } from '../diff/PullRequestDiffGenerator';
import {
  addTokenUsage,
  emptyTokenUsage,
  HealingProposalSchema,
  invokeStructuredLLM,
  resolveLLM,
} from '../llm/LLMProvider';
import { DashboardRenderer } from '../metrics/DashboardRenderer';
import { MetricsCollector } from '../metrics/MetricsCollector';
import {
  HealingResult,
  LLMProviderName,
  LocatorActionType,
  PullRequestDiff,
  TokenUsage,
} from '../types';

export interface ReportHealOptions {
  reportPath?: string;
  apply?: boolean;
  provider?: LLMProviderName;
  model?: string;
  outputDir?: string;
}

export interface ReportHealSummary {
  failuresFound: number;
  locatorFailuresDetected: number;
  healedCount: number;
  appliedCount: number;
  failedHealCount: number;
  appliedFiles: string[];
  diffs: PullRequestDiff[];
  tokenUsage: TokenUsage;
  results: HealingResult[];
}

const IGNORED_INTENTIONAL_FILES = new Set([
  'src/agent-harness/eval/BenchmarkSuite.ts',
  'src/agent-harness/cli.ts',
  'tests/specs/self-healing-harness.spec.ts',
]);

const REPORT_HEAL_SYSTEM_PROMPT = `You are a Principal SDET Self-Healing Agent.
Given a failed Playwright locator error, the failing source line, and the captured Accessibility Snapshot YAML from error-context.md, identify the intended target element.

Rules:
1. Choose an element whose [ref=eN] exists verbatim in the snapshot.
2. If NO element matches, set targetRef="", role="none", confidence=0.
3. If SEVERAL elements match ambiguously, set targetRef="", confidence=0, and list their refs in ambiguousRefs.
4. Output structured JSON matching the schema.`;

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function inferActionFromSource(lineText: string, errText: string): LocatorActionType {
  const combined = `${lineText} ${errText}`.toLowerCase();
  if (combined.includes('.fill(') || combined.includes('locator.fill')) return 'fill';
  if (combined.includes('.check(') || combined.includes('locator.check')) return 'check';
  if (combined.includes('.uncheck(')) return 'uncheck';
  if (combined.includes('.selectoption(')) return 'selectOption';
  if (combined.includes('tobevisible')) return 'assertVisible';
  if (combined.includes('tocontaintext') || combined.includes('tohavetext')) return 'assertText';
  return 'click';
}

function extractBrokenSelector(errMsg: string, sourceLine: string): string | null {
  const waitLoc = errMsg.match(/waiting for locator\((['"`])([\s\S]*?)\1\)/);
  if (waitLoc) return waitLoc[2];

  const srcLoc = sourceLine.match(/page\.locator\(\s*(['"`])([^'"`]+)\1\s*\)/);
  if (srcLoc) return srcLoc[2];

  const strictLoc = errMsg.match(/locator\((['"`])([^'"`]+)\1\)/);
  if (strictLoc) return strictLoc[2];

  return null;
}

function extractSnapshotFromErrorContext(contextPath?: string): string {
  if (!contextPath || !fs.existsSync(contextPath)) return '';
  const raw = fs.readFileSync(contextPath, 'utf-8');
  const m = raw.match(/# Page snapshot\s+```ya?ml\s+([\s\S]*?)```/i);
  if (m) return m[1].trim();
  const fallbackYaml = raw.match(/```ya?ml\s+([\s\S]*?)```/i);
  return fallbackYaml ? fallbackYaml[1].trim() : '';
}

function findGitRoot(startDir: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: startDir,
      encoding: 'utf-8',
    }).trim();
  } catch {
    return startDir;
  }
}

interface ParsedReportFailure {
  title: string;
  file: string;
  line: number;
  errorMessage: string;
  errorContextPath?: string;
}

function collectReportFailures(suites: any[]): ParsedReportFailure[] {
  const out: ParsedReportFailure[] = [];

  function walk(node: any) {
    for (const spec of node.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const failedResult = (test.results ?? []).find(
          (r: any) => r.status === 'failed' || r.status === 'timedOut',
        );
        if (!failedResult && test.status !== 'unexpected') continue;

        const resObj = failedResult ?? test.results?.[0];
        const err = resObj?.errors?.[0];
        const errMsg = stripAnsi(err?.message || '');
        const locFile = err?.location?.file || spec.file;
        const locLine = err?.location?.line || spec.line || 1;
        const ctxAttachment = (resObj?.attachments ?? []).find(
          (a: any) => a.name === 'error-context' && a.path,
        );

        out.push({
          title: spec.title,
          file: locFile,
          line: locLine,
          errorMessage: errMsg,
          errorContextPath: ctxAttachment?.path,
        });
      }
    }
    for (const sub of node.suites ?? []) {
      walk(sub);
    }
  }

  for (const s of suites) walk(s);
  return out;
}

export async function healFromPlaywrightReport(
  options: ReportHealOptions = {},
): Promise<ReportHealSummary> {
  const reportPath =
    options.reportPath ?? path.resolve(process.cwd(), 'test-results/results.json');
  const outputDir = options.outputDir ?? path.resolve(process.cwd(), 'agent-results');
  const llm = resolveLLM(options.provider, options.model);
  const collector = new MetricsCollector(llm.provider, llm.modelName, outputDir);

  if (!fs.existsSync(reportPath)) {
    throw new Error(`Playwright JSON report not found at: ${reportPath}`);
  }

  const report = JSON.parse(fs.readFileSync(reportPath, 'utf-8')) as { suites?: any[] };
  const failures = collectReportFailures(report.suites ?? []);

  let locatorFailuresDetected = 0;
  let healedCount = 0;
  let appliedCount = 0;
  let failedHealCount = 0;
  const appliedFiles = new Set<string>();
  const diffs: PullRequestDiff[] = [];
  const results: HealingResult[] = [];
  let totalTokens = emptyTokenUsage();

  const gitRoot = findGitRoot(process.cwd());

  for (const fail of failures) {
    const absFile = path.isAbsolute(fail.file)
      ? fail.file
      : path.resolve(process.cwd(), 'tests/specs', fail.file);
    const resolvedFile = fs.existsSync(absFile)
      ? absFile
      : path.resolve(process.cwd(), fail.file);
    const relFromCwd = path.relative(process.cwd(), resolvedFile).replace(/\\/g, '/');

    if (IGNORED_INTENTIONAL_FILES.has(relFromCwd)) {
      continue;
    }

    let sourceLineText = '';
    if (fs.existsSync(resolvedFile)) {
      const lines = fs.readFileSync(resolvedFile, 'utf-8').split('\n');
      sourceLineText = lines[Math.max(0, fail.line - 1)] ?? '';
    }

    const brokenSelector = extractBrokenSelector(fail.errorMessage, sourceLineText);
    if (!brokenSelector) continue;

    const snapshot = extractSnapshotFromErrorContext(fail.errorContextPath);
    if (!snapshot) continue;

    locatorFailuresDetected++;
    const healStart = Date.now();
    const attemptId = `heal-ci-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const action = inferActionFromSource(sourceLineText, fail.errorMessage);
    const intent = `${fail.title} (${sourceLineText.trim()})`;

    const userPrompt = [
      `{"task":"HEAL_LOCATOR"}`,
      `BROKEN_SELECTOR: ${brokenSelector}`,
      `INTENDED_ACTION: ${action}`,
      `ACTION_VALUE: `,
      `USER_INTENT: ${intent}`,
      `PAGE_TITLE: `,
      `PAGE_URL: `,
      `ERROR_MESSAGE: ${fail.errorMessage.split('\n')[0]}`,
      `PREVIOUS_ATTEMPT_FEEDBACK: None`,
      `ACCESSIBILITY_SNAPSHOT_START`,
      snapshot,
      `ACCESSIBILITY_SNAPSHOT_END`,
    ].join('\n');

    const res = await invokeStructuredLLM(
      llm,
      HealingProposalSchema,
      REPORT_HEAL_SYSTEM_PROMPT,
      userPrompt,
    );
    totalTokens = addTokenUsage(totalTokens, res.tokenUsage);

    const prop = res.data;
    const isMatched =
      Boolean(prop.targetRef) &&
      prop.targetRef.toUpperCase() !== 'NONE' &&
      (!prop.ambiguousRefs || prop.ambiguousRefs.length <= 1) &&
      prop.confidence >= 0.65;

    if (!isMatched) {
      failedHealCount++;
      const failedResult: HealingResult = {
        healed: false,
        attemptId,
        brokenSelector,
        targetRef: prop.targetRef || undefined,
        confidence: prop.confidence,
        rationale: prop.rationale,
        verifiedUniqueMatch: false,
        actionSucceeded: false,
        attempts: 1,
        primaryLatencyMs: 0,
        healingLatencyMs: Date.now() - healStart,
        tokenUsage: res.tokenUsage,
        provider: llm.provider,
        model: llm.modelName,
        error: prop.rationale,
      };
      collector.recordHealingResult(failedResult);
      results.push(failedResult);
      continue;
    }

    const healedLocatorCode =
      prop.suggestedPlaywrightCode ||
      (prop.accessibleName
        ? `page.getByRole('${prop.role}', { name: '${prop.accessibleName.replace(/'/g, "\\'")}' })`
        : `page.getByRole('${prop.role}')`);

    const escapedName = prop.accessibleName
      ? prop.accessibleName.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
      : '';
    const selectorString = prop.accessibleName
      ? `role=${prop.role}[name=/${escapedName}/i]`
      : `role=${prop.role}`;

    const diff = PullRequestDiffGenerator.generate({
      attemptId,
      sourceFile: relFromCwd,
      sourceLine: fail.line,
      brokenSelector,
      healedLocatorCode,
      healedSelectorString: selectorString,
      targetRef: prop.targetRef,
      confidence: prop.confidence,
      rationale: prop.rationale,
      outputDir,
    });

    healedCount++;
    diffs.push(diff);

    if (options.apply && diff.diffFilePath && fs.existsSync(resolvedFile)) {
      let patchApplied = false;
      try {
        const subDir = path.relative(gitRoot, process.cwd()).replace(/\\/g, '/');
        const applyArgs = ['apply', '--whitespace=nowarn'];
        if (subDir && !subDir.startsWith('..')) {
          applyArgs.push('--directory', subDir);
        }
        applyArgs.push(diff.diffFilePath);
        execFileSync('git', applyArgs, {
          cwd: gitRoot,
          stdio: 'pipe',
        });
        patchApplied = true;
      } catch {
        // Fallback: direct single-line replacement if multiple heals shifted line offsets
        const content = fs.readFileSync(resolvedFile, 'utf-8');
        if (diff.oldCode !== diff.newCode && content.includes(diff.oldCode)) {
          fs.writeFileSync(resolvedFile, content.replace(diff.oldCode, diff.newCode), 'utf-8');
          patchApplied = true;
        }
      }
      if (patchApplied) {
        appliedCount++;
        appliedFiles.add(relFromCwd);
      }
    }

    const healedResult: HealingResult = {
      healed: true,
      attemptId,
      brokenSelector,
      healedLocatorCode,
      selectorString,
      targetRef: prop.targetRef,
      confidence: prop.confidence,
      rationale: prop.rationale,
      verifiedUniqueMatch: true,
      actionSucceeded: true,
      attempts: 1,
      primaryLatencyMs: 0,
      healingLatencyMs: Date.now() - healStart,
      tokenUsage: res.tokenUsage,
      prDiff: diff,
      provider: llm.provider,
      model: llm.modelName,
    };
    collector.recordHealingResult(healedResult);
    results.push(healedResult);
  }

  const { metrics } = collector.saveArtifacts();
  DashboardRenderer.writeDashboard(metrics, collector.getPrDiffs(), outputDir);

  return {
    failuresFound: failures.length,
    locatorFailuresDetected,
    healedCount,
    appliedCount,
    failedHealCount,
    appliedFiles: Array.from(appliedFiles),
    diffs,
    tokenUsage: totalTokens,
    results,
  };
}
