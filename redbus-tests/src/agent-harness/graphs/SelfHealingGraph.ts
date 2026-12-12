import { expect, Locator, Page } from '@playwright/test';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { SnapshotAnalyzer } from '../accessibility/SnapshotAnalyzer';
import { PullRequestDiffGenerator } from '../diff/PullRequestDiffGenerator';
import {
  addTokenUsage,
  emptyTokenUsage,
  HealingProposalSchema,
  invokeStructuredLLM,
  ResolvedLLM,
} from '../llm/LLMProvider';
import {
  HealingProposal,
  HealingRequest,
  HealingResult,
  LocatorActionType,
  PullRequestDiff,
  TokenUsage,
} from '../types';

export interface SelfHealingOptions {
  llm: ResolvedLLM;
  maxAttempts?: number;
  minConfidence?: number;
  outputDir?: string;
  actionTimeoutMs?: number;
}

const HealingState = Annotation.Root({
  attemptId: Annotation<string>({ reducer: (_, b) => b, default: () => '' }),
  request: Annotation<HealingRequest>({ reducer: (_, b) => b }),
  ariaSnapshot: Annotation<string>({ reducer: (_, b) => b, default: () => '' }),
  attempts: Annotation<number>({ reducer: (_, b) => b, default: () => 0 }),
  maxAttempts: Annotation<number>({ reducer: (_, b) => b, default: () => 2 }),
  feedbackHistory: Annotation<string[]>({
    reducer: (a, b) => [...a, ...b],
    default: () => [],
  }),
  proposal: Annotation<HealingProposal | null>({ reducer: (_, b) => b, default: () => null }),
  healedLocatorCode: Annotation<string>({ reducer: (_, b) => b, default: () => '' }),
  selectorString: Annotation<string>({ reducer: (_, b) => b, default: () => '' }),
  verifiedUniqueMatch: Annotation<boolean>({ reducer: (_, b) => b, default: () => false }),
  actionSucceeded: Annotation<boolean>({ reducer: (_, b) => b, default: () => false }),
  abortRetry: Annotation<boolean>({ reducer: (_, b) => b, default: () => false }),
  tokenUsage: Annotation<TokenUsage>({
    reducer: (a, b) => addTokenUsage(a, b),
    default: () => emptyTokenUsage(),
  }),
  prDiff: Annotation<PullRequestDiff | undefined>({ reducer: (_, b) => b, default: () => undefined }),
  error: Annotation<string>({ reducer: (_, b) => b, default: () => '' }),
});

const HEALING_SYSTEM_PROMPT = `You are a Principal SDET Self-Healing Agent specializing in Playwright & Web Accessibility Trees.
Your task: When a primary Playwright DOM selector breaks due to UI/DOM drift, inspect the live Accessibility Tree snapshot (YAML with [ref=eN] handles) and identify the intended target element.

Rules:
1. Choose an element whose [ref=eN] exists verbatim in the snapshot.
2. Match the element's ARIA role to the intended Playwright action (e.g., textbox/combobox for fill, checkbox/switch for check, button/link/option/tab for click).
3. Prefer accessible semantics (role + accessible name) over brittle CSS/XPath.
4. Never repeat a ref that already failed in PREVIOUS_ATTEMPT_FEEDBACK.
5. If NO element in the snapshot reasonably matches the broken selector and intent, set targetRef="", role="none", confidence=0, and explain why in rationale.
6. If SEVERAL elements in the snapshot match ambiguously with no clear distinguishing attribute, set targetRef="", confidence=0, list their refs in ambiguousRefs, and explain why in rationale.
7. Output structured JSON matching the schema.`;

async function executePlaywrightAction(
  locator: Locator,
  action: LocatorActionType,
  value?: string,
  timeoutMs = 5_000,
): Promise<void> {
  const target = locator;
  switch (action) {
    case 'click':
      await target.click({ timeout: timeoutMs });
      break;
    case 'fill':
      await target.fill(value ?? '', { timeout: timeoutMs });
      break;
    case 'check':
      await target.check({ timeout: timeoutMs });
      break;
    case 'uncheck':
      await target.uncheck({ timeout: timeoutMs });
      break;
    case 'selectOption':
      await target.selectOption(value ?? '', { timeout: timeoutMs });
      break;
    case 'hover':
      await target.hover({ timeout: timeoutMs });
      break;
    case 'press':
      await target.press(value ?? 'Enter', { timeout: timeoutMs });
      break;
    case 'waitFor':
      await target.waitFor({ state: 'visible', timeout: timeoutMs });
      break;
    case 'assertVisible':
      await expect(target).toBeVisible({ timeout: timeoutMs });
      break;
    case 'assertText':
      await expect(target).toContainText(value ?? '', { timeout: timeoutMs });
      break;
  }
}

export class SelfHealingGraph {
  private readonly llm: ResolvedLLM;
  private readonly maxAttempts: number;
  private readonly minConfidence: number;
  private readonly outputDir?: string;
  private readonly actionTimeoutMs: number;

  constructor(options: SelfHealingOptions) {
    this.llm = options.llm;
    this.maxAttempts = options.maxAttempts ?? 2;
    this.minConfidence = options.minConfidence ?? 0.65;
    this.outputDir = options.outputDir;
    this.actionTimeoutMs = options.actionTimeoutMs ?? 5_000;
  }

  async heal(
    page: Page,
    request: Omit<HealingRequest, 'ariaSnapshot' | 'pageUrl' | 'pageTitle'>,
    primaryLatencyMs = 0,
  ): Promise<HealingResult> {
    const start = Date.now();
    const attemptId = `heal-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const fullRequest: HealingRequest = {
      ...request,
      pageUrl: page.url(),
      pageTitle: await page.title().catch(() => ''),
      ariaSnapshot: '',
    };

    const graph = new StateGraph(HealingState)
      .addNode('captureAccessibilityTree', async (state) => {
        const snapshot = await SnapshotAnalyzer.captureAriaSnapshot(page);
        return {
          ariaSnapshot: snapshot,
          request: { ...state.request, ariaSnapshot: snapshot },
        };
      })
      .addNode('diagnoseAndPropose', async (state) => {
        const nextAttempt = state.attempts + 1;
        const feedbackText =
          state.feedbackHistory.length > 0 ? state.feedbackHistory.join(' | ') : 'None';

        const userPrompt = [
          `{"task":"HEAL_LOCATOR"}`,
          `BROKEN_SELECTOR: ${state.request.brokenSelector}`,
          `INTENDED_ACTION: ${state.request.action}`,
          `ACTION_VALUE: ${state.request.actionValue ?? ''}`,
          `USER_INTENT: ${state.request.intent ?? ''}`,
          `PAGE_TITLE: ${state.request.pageTitle}`,
          `PAGE_URL: ${state.request.pageUrl}`,
          `ERROR_MESSAGE: ${state.request.errorMessage.split('\n')[0]}`,
          `PREVIOUS_ATTEMPT_FEEDBACK: ${feedbackText}`,
          `ACCESSIBILITY_SNAPSHOT_START`,
          state.ariaSnapshot,
          `ACCESSIBILITY_SNAPSHOT_END`,
        ].join('\n');

        const res = await invokeStructuredLLM(
          this.llm,
          HealingProposalSchema,
          HEALING_SYSTEM_PROMPT,
          userPrompt,
        );

        return {
          attempts: nextAttempt,
          proposal: res.data,
          tokenUsage: res.tokenUsage,
        };
      })
      .addNode('verifyCandidateInDom', async (state) => {
        const prop = state.proposal;
        if (!prop) {
          return {
            actionSucceeded: false,
            abortRetry: true,
            error: 'No healing proposal returned by LLM.',
            feedbackHistory: ['LLM returned null proposal.'],
          };
        }

        if (prop.ambiguousRefs && prop.ambiguousRefs.length > 1) {
          return {
            actionSucceeded: false,
            abortRetry: true,
            verifiedUniqueMatch: false,
            error: prop.rationale || `Ambiguous match: multiple accessibility refs (${prop.ambiguousRefs.join(', ')}) match.`,
            feedbackHistory: [prop.rationale || `Ambiguous refs: ${prop.ambiguousRefs.join(', ')}`],
          };
        }

        if (!prop.targetRef || prop.targetRef.toUpperCase() === 'NONE' || prop.confidence < this.minConfidence) {
          return {
            actionSucceeded: false,
            abortRetry: true,
            verifiedUniqueMatch: false,
            error:
              prop.rationale ||
              `No confident match found (targetRef="${prop.targetRef}", confidence=${prop.confidence}).`,
            feedbackHistory: [prop.rationale || 'No matching element found.'],
          };
        }

        const synthesized = await SnapshotAnalyzer.synthesizeDurableLocator(
          page,
          prop.targetRef,
          prop.role,
          prop.accessibleName,
        );

        if (!synthesized) {
          return {
            actionSucceeded: false,
            error: `ARIA ref=${prop.targetRef} not found in live DOM.`,
            feedbackHistory: [`Candidate ref=${prop.targetRef} was not found in live DOM.`],
          };
        }

        if (!synthesized.isUnique || synthesized.matchCount !== 1) {
          return {
            healedLocatorCode: synthesized.locatorCode,
            selectorString: synthesized.selectorString,
            verifiedUniqueMatch: false,
            actionSucceeded: false,
            abortRetry: true,
            error: `Ambiguous match: ${synthesized.matchCount} DOM elements match healed locator ${synthesized.locatorCode} for [ref=${prop.targetRef}].`,
            feedbackHistory: [
              `Ambiguous match: ${synthesized.matchCount} DOM elements matched ${synthesized.locatorCode}.`,
            ],
          };
        }

        try {
          await executePlaywrightAction(
            synthesized.locator,
            state.request.action,
            state.request.actionValue,
            this.actionTimeoutMs,
          );
          return {
            healedLocatorCode: synthesized.locatorCode,
            selectorString: synthesized.selectorString,
            verifiedUniqueMatch: synthesized.isUnique && synthesized.matchesTargetNode,
            actionSucceeded: true,
            abortRetry: false,
            error: '',
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            healedLocatorCode: synthesized.locatorCode,
            selectorString: synthesized.selectorString,
            verifiedUniqueMatch: synthesized.isUnique,
            actionSucceeded: false,
            error: msg,
            feedbackHistory: [
              `Candidate ref=${prop.targetRef} (${synthesized.locatorCode}) failed action "${state.request.action}": ${msg.split('\n')[0]}`,
            ],
          };
        }
      })
      .addNode('generatePrDiff', async (state) => {
        if (!state.proposal || !state.actionSucceeded) {
          return {};
        }
        const diff = PullRequestDiffGenerator.generate({
          attemptId: state.attemptId,
          sourceFile: state.request.sourceFile,
          sourceLine: state.request.sourceLine,
          brokenSelector: state.request.brokenSelector,
          healedLocatorCode: state.healedLocatorCode,
          healedSelectorString: state.selectorString,
          targetRef: state.proposal.targetRef,
          confidence: state.proposal.confidence,
          rationale: state.proposal.rationale,
          outputDir: this.outputDir,
        });
        return { prDiff: diff };
      })
      .addNode('finalizeFailure', async (state) => ({
        actionSucceeded: false,
        error: state.error || 'Self-healing exhausted maximum attempts.',
      }))
      .addEdge(START, 'captureAccessibilityTree')
      .addEdge('captureAccessibilityTree', 'diagnoseAndPropose')
      .addEdge('diagnoseAndPropose', 'verifyCandidateInDom')
      .addConditionalEdges('verifyCandidateInDom', (state) => {
        if (state.actionSucceeded) return 'generatePrDiff';
        if (state.abortRetry) return 'finalizeFailure';
        if (state.attempts < state.maxAttempts) return 'diagnoseAndPropose';
        return 'finalizeFailure';
      })
      .addEdge('generatePrDiff', END)
      .addEdge('finalizeFailure', END)
      .compile();

    const finalState = await graph.invoke({
      attemptId,
      request: fullRequest,
      maxAttempts: this.maxAttempts,
    });

    const healingLatencyMs = Date.now() - start;

    return {
      healed: Boolean(finalState.actionSucceeded && finalState.healedLocatorCode),
      attemptId,
      brokenSelector: request.brokenSelector,
      healedLocatorCode: finalState.healedLocatorCode || undefined,
      selectorString: finalState.selectorString || undefined,
      targetRef: finalState.proposal?.targetRef,
      confidence: finalState.proposal?.confidence ?? 0,
      rationale: finalState.proposal?.rationale ?? finalState.error,
      verifiedUniqueMatch: finalState.verifiedUniqueMatch,
      actionSucceeded: finalState.actionSucceeded,
      attempts: finalState.attempts,
      primaryLatencyMs,
      healingLatencyMs,
      tokenUsage: finalState.tokenUsage,
      prDiff: finalState.prDiff,
      provider: this.llm.provider,
      model: this.llm.modelName,
      error: finalState.error || undefined,
    };
  }
}
