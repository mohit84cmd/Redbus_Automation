import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { expect, Page } from '@playwright/test';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { SnapshotAnalyzer } from '../accessibility/SnapshotAnalyzer';
import {
  addTokenUsage,
  emptyTokenUsage,
  invokeStructuredLLM,
  PlannedStepSchema,
  ResolvedLLM,
} from '../llm/LLMProvider';
import {
  ExplorationResult,
  PlannedStep,
  RecordedStep,
  TokenUsage,
  UserStoryInput,
} from '../types';

export interface GenerateAndFreezeOptions {
  llm: ResolvedLLM;
  frozenOutDir?: string;
  verifyFrozen?: boolean;
}

const ExploreState = Annotation.Root({
  story: Annotation<UserStoryInput>({ reducer: (_, b) => b }),
  currentUrl: Annotation<string>({ reducer: (_, b) => b, default: () => '' }),
  currentTitle: Annotation<string>({ reducer: (_, b) => b, default: () => '' }),
  ariaSnapshot: Annotation<string>({ reducer: (_, b) => b, default: () => '' }),
  nextPlan: Annotation<PlannedStep | null>({ reducer: (_, b) => b, default: () => null }),
  steps: Annotation<RecordedStep[]>({
    reducer: (a, b) => [...a, ...b],
    default: () => [],
  }),
  errors: Annotation<string[]>({
    reducer: (a, b) => [...a, ...b],
    default: () => [],
  }),
  done: Annotation<boolean>({ reducer: (_, b) => b, default: () => false }),
  stepIterations: Annotation<number>({ reducer: (_, b) => b, default: () => 0 }),
  tokenUsage: Annotation<TokenUsage>({
    reducer: (a, b) => addTokenUsage(a, b),
    default: () => emptyTokenUsage(),
  }),
  frozenCode: Annotation<string>({ reducer: (_, b) => b, default: () => '' }),
  frozenSpecPath: Annotation<string>({ reducer: (_, b) => b, default: () => '' }),
});

const PLANNER_SYSTEM_PROMPT = `You are an Autonomous QA Test Explorer Agent (LangGraph + Playwright).
Your goal is to execute a user story step-by-step against a live web page using its Accessibility Tree snapshot ([ref=eN]), verifying each interaction and assertion along the way.

Rules:
1. Perform ONE atomic Playwright action or assertion per turn.
2. Always inspect EXECUTED_STEPS so you do not repeat completed steps.
3. For fill/click/check/assertVisible/assertText, specify targetRef (e.g. "e6") matching an element in ACCESSIBILITY_SNAPSHOT.
4. Set action="finish" and done=true ONLY after all steps and assertions in the user story are verified.
5. Output structured JSON matching the schema.`;

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'generated-story'
  );
}

function escapeSingle(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function escapeRegex(val: string): string {
  return val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatStepLocator(step: RecordedStep): string {
  const code = step.locatorCode || "page.locator('body')";
  if (step.isUnique || code.endsWith('.first()')) {
    return code;
  }
  return `${code}.first()`;
}

export function compileFrozenPlaywrightSpec(
  story: UserStoryInput,
  steps: RecordedStep[],
  frozenSpecPath: string,
): string {
  const tags = (story.tags && story.tags.length > 0 ? story.tags : ['@frozen', '@generated']).join(' ');
  const isMocked = Boolean(story.mockMode);
  const specDir = path.dirname(path.resolve(frozenSpecPath));
  const mockManagerAbs = path.resolve(process.cwd(), 'tests/utils/MockApiManager');
  const mockImportPath = path.relative(specDir, mockManagerAbs).replace(/\\/g, '/');
  const normalizedMockImport = mockImportPath.startsWith('.') ? mockImportPath : `./${mockImportPath}`;

  const bodyLines: string[] = [];

  if (isMocked) {
    bodyLines.push(`  await MockApiManager.injectFullMockSuite(page);`);
  }

  for (const step of steps) {
    bodyLines.push(`  // Step ${step.stepIndex}: ${step.description}`);
    const locExpr = formatStepLocator(step);
    switch (step.action) {
      case 'goto':
        bodyLines.push(`  await page.goto('${escapeSingle(step.value || story.startUrl)}', { waitUntil: 'domcontentloaded' });`);
        break;
      case 'fill':
        bodyLines.push(`  await ${locExpr}.fill('${escapeSingle(step.value ?? '')}');`);
        break;
      case 'click':
        bodyLines.push(`  await ${locExpr}.click();`);
        break;
      case 'check':
        bodyLines.push(`  await ${locExpr}.check();`);
        break;
      case 'press':
        bodyLines.push(`  await ${locExpr}.press('${escapeSingle(step.value ?? 'Enter')}');`);
        break;
      case 'selectOption':
        bodyLines.push(`  await ${locExpr}.selectOption('${escapeSingle(step.value ?? '')}');`);
        break;
      case 'assertVisible':
        bodyLines.push(`  await expect(${locExpr}).toBeVisible();`);
        break;
      case 'assertText':
        bodyLines.push(
          `  await expect(${locExpr}).toContainText('${escapeSingle(step.value ?? '')}');`,
        );
        break;
      case 'assertUrl':
        bodyLines.push(`  await expect(page).toHaveURL(/${escapeRegex(step.value ?? '')}/i);`);
        break;
      default:
        break;
    }
  }

  const lines = [
    `// =============================================================================`,
    `// FROZEN DETERMINISTIC PLAYWRIGHT TEST (Generate-Then-Freeze Pattern)`,
    `// Story ID : ${story.id}`,
    `// Title    : ${story.title}`,
    `// Generated: ${new Date().toISOString()}`,
    `// Zero LLM calls at runtime — fast, predictable, inexpensive CI execution.`,
    `// =============================================================================`,
    ``,
    `import { test, expect } from '@playwright/test';`,
    ...(isMocked ? [`import { MockApiManager } from '${normalizedMockImport}';`] : []),
    ``,
    `test.describe('${escapeSingle(story.title)} ${tags}', () => {`,
    `  test.use({ storageState: undefined });`,
    ``,
    `  test('${escapeSingle(story.id)} | ${escapeSingle(story.title)}', async ({ page }) => {`,
    ...bodyLines.map((l) => `  ${l}`),
    `  });`,
    `});`,
    ``,
  ];

  return lines.join('\n');
}

export class GenerateAndFreezeGraph {
  private readonly llm: ResolvedLLM;
  private readonly frozenOutDir: string;
  private readonly verifyFrozen: boolean;

  constructor(options: GenerateAndFreezeOptions) {
    this.llm = options.llm;
    this.frozenOutDir = options.frozenOutDir ?? path.resolve(process.cwd(), 'tests/specs/frozen');
    this.verifyFrozen = options.verifyFrozen ?? false;
  }

  async exploreAndFreeze(page: Page, story: UserStoryInput): Promise<ExplorationResult> {
    const start = Date.now();
    const maxSteps = story.maxSteps ?? 10;
    const outFile = path.join(this.frozenOutDir, `${slugify(story.id || story.title)}.frozen.spec.ts`);

    const graph = new StateGraph(ExploreState)
      .addNode('navigateAndObserve', async (state) => {
        const navStart = Date.now();
        if (state.story.mockMode) {
          const { MockApiManager } = await import('../../../tests/utils/MockApiManager');
          await MockApiManager.injectFullMockSuite(page);
        }

        await page.goto(state.story.startUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
        const ariaSnapshot = await SnapshotAnalyzer.captureAriaSnapshot(page);
        const currentUrl = page.url();
        const currentTitle = await page.title().catch(() => '');

        const gotoStep: RecordedStep = {
          stepIndex: 1,
          description: `Navigate to ${state.story.startUrl}`,
          action: 'goto',
          value: state.story.startUrl,
          verified: true,
          durationMs: Date.now() - navStart,
          urlAfter: currentUrl,
        };

        return {
          ariaSnapshot,
          currentUrl,
          currentTitle,
          steps: [gotoStep],
        };
      })
      .addNode('planNextStep', async (state) => {
        const historyText = state.steps
          .map(
            (s) =>
              `${s.stepIndex}. [${s.action}] ${s.description}${s.value ? ` (value="${s.value}")` : ''} -> ${s.verified ? 'OK' : `FAILED: ${s.error}`}`,
          )
          .join('\n');

        const userPrompt = [
          `{"task":"PLAN_NEXT_TEST_STEP"}`,
          `USER_STORY_START`,
          state.story.story,
          `USER_STORY_END`,
          `CURRENT_URL: ${state.currentUrl}`,
          `CURRENT_TITLE: ${state.currentTitle}`,
          `EXECUTED_STEPS_START`,
          historyText || 'None',
          `EXECUTED_STEPS_END`,
          `ACCESSIBILITY_SNAPSHOT_START`,
          state.ariaSnapshot,
          `ACCESSIBILITY_SNAPSHOT_END`,
        ].join('\n');

        const res = await invokeStructuredLLM(
          this.llm,
          PlannedStepSchema,
          PLANNER_SYSTEM_PROMPT,
          userPrompt,
        );

        return {
          nextPlan: res.data,
          stepIterations: state.stepIterations + 1,
          tokenUsage: res.tokenUsage,
        };
      })
      .addNode('executeAndVerifyStep', async (state) => {
        const plan = state.nextPlan;
        if (!plan || plan.done || plan.action === 'finish') {
          return { done: true };
        }

        const stepStart = Date.now();
        const nextIdx = state.steps.length + 1;
        const desc = plan.targetDescription || plan.thought;

        try {
          if (plan.action === 'assertUrl') {
            await expect(page).toHaveURL(new RegExp(escapeRegex(plan.value ?? ''), 'i'), {
              timeout: 5_000,
            });
            const recorded: RecordedStep = {
              stepIndex: nextIdx,
              description: desc,
              action: 'assertUrl',
              value: plan.value,
              verified: true,
              durationMs: Date.now() - stepStart,
              urlAfter: page.url(),
            };
            return {
              steps: [recorded],
              currentUrl: page.url(),
              currentTitle: await page.title().catch(() => ''),
            };
          }

          if (!plan.targetRef) {
            throw new Error(`Action "${plan.action}" requires targetRef.`);
          }

          const synth = await SnapshotAnalyzer.synthesizeDurableLocator(page, plan.targetRef);
          if (!synth) {
            throw new Error(`Could not resolve targetRef "${plan.targetRef}" in DOM.`);
          }

          const target = synth.locator.first();
          switch (plan.action) {
            case 'fill':
              await target.fill(plan.value ?? '', { timeout: 5_000 });
              break;
            case 'click':
              await target.click({ timeout: 5_000 });
              await page.waitForLoadState('domcontentloaded', { timeout: 3_000 }).catch(() => {});
              break;
            case 'check':
              await target.check({ timeout: 5_000 });
              break;
            case 'press':
              await target.press(plan.value ?? 'Enter', { timeout: 5_000 });
              break;
            case 'selectOption':
              await target.selectOption(plan.value ?? '', { timeout: 5_000 });
              break;
            case 'assertVisible':
              await expect(target).toBeVisible({ timeout: 5_000 });
              break;
            case 'assertText':
              await expect(target).toContainText(plan.value ?? '', { timeout: 5_000 });
              break;
          }

          const newSnapshot = await SnapshotAnalyzer.captureAriaSnapshot(page);
          const recorded: RecordedStep = {
            stepIndex: nextIdx,
            description: desc,
            action: plan.action,
            locatorCode: synth.locatorCode,
            selectorString: synth.selectorString,
            isUnique: synth.isUnique,
            value: plan.value,
            targetRef: plan.targetRef,
            verified: true,
            durationMs: Date.now() - stepStart,
            urlAfter: page.url(),
          };

          return {
            steps: [recorded],
            ariaSnapshot: newSnapshot,
            currentUrl: page.url(),
            currentTitle: await page.title().catch(() => ''),
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const failedStep: RecordedStep = {
            stepIndex: nextIdx,
            description: desc,
            action: plan.action,
            value: plan.value,
            targetRef: plan.targetRef,
            verified: false,
            durationMs: Date.now() - stepStart,
            error: msg.split('\n')[0],
          };
          return {
            steps: [failedStep],
            errors: [msg.split('\n')[0]],
          };
        }
      })
      .addNode('freezeToPlaywrightSpec', async (state) => {
        const verifiedSteps = state.steps.filter((s) => s.verified);
        const code = compileFrozenPlaywrightSpec(state.story, verifiedSteps, outFile);
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, code, 'utf-8');
        return {
          frozenCode: code,
          frozenSpecPath: outFile,
        };
      })
      .addEdge(START, 'navigateAndObserve')
      .addEdge('navigateAndObserve', 'planNextStep')
      .addEdge('planNextStep', 'executeAndVerifyStep')
      .addConditionalEdges('executeAndVerifyStep', (state) => {
        if (state.done) return 'freezeToPlaywrightSpec';
        if (state.stepIterations >= maxSteps) return 'freezeToPlaywrightSpec';
        if (state.errors.length >= 3) return 'freezeToPlaywrightSpec';
        return 'planNextStep';
      })
      .addEdge('freezeToPlaywrightSpec', END)
      .compile();

    const finalState = await graph.invoke({ story });
    const exploreLatencyMs = Date.now() - start;

    let frozenReplayPassed: boolean | undefined;
    let frozenReplayLatencyMs: number | undefined;
    let speedupFactor: number | undefined;

    if (this.verifyFrozen && finalState.frozenSpecPath) {
      const replayStart = Date.now();
      try {
        execFileSync(
          'npx',
          ['playwright', 'test', finalState.frozenSpecPath, '--project=chromium', '--reporter=line'],
          {
            cwd: process.cwd(),
            stdio: 'pipe',
            timeout: 60_000,
          },
        );
        frozenReplayLatencyMs = Date.now() - replayStart;
        frozenReplayPassed = true;
      } catch {
        frozenReplayLatencyMs = Date.now() - replayStart;
        frozenReplayPassed = false;
      }
      if (frozenReplayLatencyMs > 0) {
        speedupFactor = Number((exploreLatencyMs / frozenReplayLatencyMs).toFixed(2));
      }
    }

    const verifiedCount = finalState.steps.filter((s) => s.verified).length;
    const replayOk = !this.verifyFrozen || frozenReplayPassed === true;
    const success = verifiedCount > 1 && finalState.done && replayOk;

    return {
      storyId: story.id,
      title: story.title,
      success,
      steps: finalState.steps,
      frozenSpecPath: finalState.frozenSpecPath || undefined,
      frozenCode: finalState.frozenCode || undefined,
      frozenReplayPassed,
      exploreLatencyMs,
      frozenReplayLatencyMs,
      speedupFactor,
      tokenUsage: finalState.tokenUsage,
      provider: this.llm.provider,
      model: this.llm.modelName,
      errors: finalState.errors,
    };
  }
}
