import { z } from 'zod';

// =============================================================================
// Core Types & Zod Schemas for the Self-Healing & Agentic Playwright Harness
// =============================================================================

export type LLMProviderName = 'openai' | 'anthropic' | 'google' | 'local-heuristic';

export type LocatorActionType =
  | 'click'
  | 'fill'
  | 'check'
  | 'uncheck'
  | 'selectOption'
  | 'hover'
  | 'press'
  | 'waitFor'
  | 'assertVisible'
  | 'assertText';

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface AccessibilityElement {
  ref: string;
  role: string;
  name?: string;
  level?: number;
  placeholder?: string;
  url?: string;
  checked?: boolean | 'mixed';
  disabled?: boolean;
  rawLine: string;
  depth: number;
}

export interface HealingRequest {
  brokenSelector: string;
  action: LocatorActionType;
  actionValue?: string;
  intent?: string;
  errorMessage: string;
  sourceFile?: string;
  sourceLine?: number;
  pageUrl: string;
  pageTitle: string;
  ariaSnapshot: string;
}

export const HealingProposalSchema = z.object({
  targetRef: z
    .string()
    .describe('The exact ARIA reference ID from the snapshot (e.g. "e6") matching the intended element, or "" if no unique match exists.'),
  role: z
    .string()
    .describe('The ARIA role of the target element (e.g. "button", "textbox", "combobox", "link", "checkbox"), or "none" when unmatched.'),
  accessibleName: z
    .string()
    .optional()
    .describe('The accessible name of the element if present in the snapshot.'),
  suggestedPlaywrightCode: z
    .string()
    .describe('Candidate Playwright locator expression, e.g. page.getByRole("button", { name: "Search buses" }), or "" when unmatched/ambiguous.'),
  confidence: z
    .number()
    .min(0)
    .max(1)
    .describe('Confidence score between 0 and 1 (0 if no element matches or multiple elements match ambiguously).'),
  rationale: z
    .string()
    .describe('Concise explanation of why this element matches, or why healing failed (no match / ambiguous).'),
  ambiguousRefs: z
    .array(z.string())
    .optional()
    .describe('ARIA ref IDs of competing elements when multiple elements match ambiguously.'),
});

export type HealingProposal = z.infer<typeof HealingProposalSchema>;

export interface PullRequestDiff {
  id: string;
  timestamp: string;
  filePath: string;
  line?: number;
  oldCode: string;
  newCode: string;
  unifiedDiff: string;
  prMarkdown: string;
  confidence: number;
  rationale: string;
  diffFilePath?: string;
}

export interface HealingResult {
  healed: boolean;
  attemptId: string;
  brokenSelector: string;
  healedLocatorCode?: string;
  selectorString?: string;
  targetRef?: string;
  confidence: number;
  rationale: string;
  verifiedUniqueMatch: boolean;
  actionSucceeded: boolean;
  attempts: number;
  primaryLatencyMs: number;
  healingLatencyMs: number;
  tokenUsage: TokenUsage;
  prDiff?: PullRequestDiff;
  provider: LLMProviderName;
  model: string;
  error?: string;
}

// ── Generate-Then-Freeze Types ───────────────────────────────────────────────

export interface UserStoryInput {
  id: string;
  title: string;
  story: string;
  startUrl: string;
  tags?: string[];
  mockMode?: boolean;
  maxSteps?: number;
}

export const PlannedStepSchema = z.object({
  done: z
    .boolean()
    .describe('True ONLY when every requirement and assertion in the user story has been verified in the browser.'),
  thought: z
    .string()
    .describe('Brief reasoning about the current page state and what step to execute next (or why the story is complete).'),
  action: z
    .enum([
      'click',
      'fill',
      'check',
      'press',
      'selectOption',
      'assertVisible',
      'assertText',
      'assertUrl',
      'finish',
    ])
    .describe('The next atomic Playwright action or assertion to execute.'),
  targetRef: z
    .string()
    .optional()
    .describe('ARIA ref ID (e.g. "e6") from the snapshot for element actions/assertions.'),
  targetDescription: z
    .string()
    .optional()
    .describe('Human-readable label of the target element for readable frozen test comments.'),
  value: z
    .string()
    .optional()
    .describe('Text to fill, key to press, option to select, or expected text/URL regex substring.'),
});

export type PlannedStep = z.infer<typeof PlannedStepSchema>;

export interface RecordedStep {
  stepIndex: number;
  description: string;
  action: PlannedStep['action'] | 'goto';
  locatorCode?: string;
  selectorString?: string;
  isUnique?: boolean;
  value?: string;
  targetRef?: string;
  verified: boolean;
  durationMs: number;
  urlAfter?: string;
  error?: string;
}

export interface ExplorationResult {
  storyId: string;
  title: string;
  success: boolean;
  steps: RecordedStep[];
  frozenSpecPath?: string;
  frozenCode?: string;
  frozenReplayPassed?: boolean;
  exploreLatencyMs: number;
  frozenReplayLatencyMs?: number;
  speedupFactor?: number;
  tokenUsage: TokenUsage;
  provider: LLMProviderName;
  model: string;
  errors: string[];
}

// ── Evaluation Metrics & Quality Gate Types ──────────────────────────────────

export interface MetricEventRecord {
  id: string;
  timestamp: string;
  kind: 'healing' | 'primary_ok' | 'explore_freeze' | 'frozen_replay';
  label: string;
  success: boolean;
  latencyMs: number;
  tokenUsage: TokenUsage;
  provider: LLMProviderName;
  model: string;
  details?: Record<string, unknown>;
}

export interface QualityGateConfig {
  minHealingAccuracyPercent: number;
  minFrozenReplayPassRatePercent: number;
  maxP95HealingLatencyMs: number;
  maxAvgTokensPerRun: number;
}

export interface QualityGateCheck {
  name: string;
  actual: number;
  threshold: string;
  passed: boolean;
}

export interface QualityGateReport {
  passed: boolean;
  checks: QualityGateCheck[];
}

export interface EvaluationMetrics {
  runId: string;
  timestamp: string;
  provider: LLMProviderName;
  model: string;
  healing: {
    totalPrimaryChecks: number;
    primarySuccesses: number;
    totalHealingAttempts: number;
    successfulHeals: number;
    verifiedActions: number;
    failedHeals: number;
    accuracyPercent: number;
    avgPrimaryLatencyMs: number;
    avgHealingLatencyMs: number;
    p95HealingLatencyMs: number;
    avgTokensPerHealing: number;
  };
  generation: {
    storiesExplored: number;
    storiesFrozen: number;
    totalStepsGenerated: number;
    frozenReplayAttempts: number;
    frozenReplayPassed: number;
    avgExploreLatencyMs: number;
    p95ExploreLatencyMs: number;
    avgFrozenReplayLatencyMs: number;
    avgTokensPerExplore: number;
    speedupFactor: number;
  };
  tokens: TokenUsage;
  totalExecutionLatencyMs: number;
  prDiffsCount: number;
  qualityGates?: QualityGateReport;
  records: MetricEventRecord[];
}

// ── Calibration Types ────────────────────────────────────────────────────────

export interface CalibrationLabel {
  id: string;
  description: string;
  html: string;
  brokenSelector: string;
  action: LocatorActionType;
  actionValue?: string;
  intent: string;
  expectedOutcome: 'matched' | 'not_found' | 'ambiguous';
  expectedRole?: string;
  expectedAccessibleName?: string;
}

export interface CalibrationDisagreement {
  id: string;
  description: string;
  expectedOutcome: string;
  actualOutcome: string;
  details: string;
}

export interface CalibrationResult {
  totalCases: number;
  agreedCases: number;
  agreementPercent: number;
  thresholdPercent: number;
  passed: boolean;
  provider: LLMProviderName;
  model: string;
  tokenUsage: TokenUsage;
  durationMs: number;
  disagreements: CalibrationDisagreement[];
}

// ── Spec-to-PR QA Pipeline Types ─────────────────────────────────────────────

export const ScenarioSchema = z.object({
  title: z.string(),
  type: z.enum(['positive', 'negative', 'boundary', 'security']),
  layer: z.enum(['api', 'ui']),
  steps: z.array(z.string()),
  expected: z.string(),
});

export type QAScenario = z.infer<typeof ScenarioSchema>;

export const PlanSchema = z.object({
  scenarios: z.array(ScenarioSchema),
});

export const GeneratedFileSchema = z.object({
  path: z.string().describe('Relative path under tests/ or pages/ ending with .ts'),
  content: z.string().describe('Full TypeScript file source code'),
});

export const GeneratedFilesSchema = z.object({
  files: z.array(GeneratedFileSchema),
});

export const FixProposalSchema = z.object({
  productBugs: z.array(z.string()),
  files: z.array(GeneratedFileSchema),
});

export const SupervisorDecisionSchema = z.object({
  nextWorker: z.enum([
    'planner',
    'apiGenerator',
    'uiGenerator',
    'executor',
    'fixer',
    'review',
    'end',
  ]),
  reason: z.string(),
});

export interface SpecToPrInput {
  ticket: string;
  spec: string;
  apiUrl: string;
  uiUrl: string;
  pages: string[];
  repo: string;
  jiraIssueKey?: string;
  useDocker?: boolean;
  mockMode?: boolean;
  dryRun?: boolean;
  playwrightVersion?: string;
  maxFixes?: number;
  checkpointDir?: string;
}

export interface SpecToPrReviewPayload {
  passed: boolean;
  productBugs: string[];
  files: string[];
  changesByFixer: string;
  logTail: string;
  workdir: string;
  supervisorTrace: string[];
}

export interface SpecToPrResult {
  paused: boolean;
  threadId: string;
  reviewPayload?: SpecToPrReviewPayload;
  approved?: boolean;
  passed: boolean;
  productBugs: string[];
  files: Record<string, string>;
  workdir: string;
  prUrl?: string;
  supervisorTrace: string[];
  tokenUsage: TokenUsage;
  durationMs: number;
  provider: LLMProviderName;
  model: string;
}
