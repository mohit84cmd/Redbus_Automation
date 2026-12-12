import { BaseChatModel, BaseChatModelParams } from '@langchain/core/language_models/chat_models';
import { CallbackManagerForLLMRun } from '@langchain/core/callbacks/manager';
import { AIMessage, BaseMessage, HumanMessage, SystemMessage } from '@langchain/core/messages';
import { ChatResult } from '@langchain/core/outputs';
import { ChatOpenAI } from '@langchain/openai';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { z } from 'zod';
import { SnapshotAnalyzer } from '../accessibility/SnapshotAnalyzer';
import {
  AccessibilityElement,
  HealingProposal,
  HealingProposalSchema,
  LLMProviderName,
  PlannedStep,
  PlannedStepSchema,
  TokenUsage,
} from '../types';

// Approximate USD per 1M tokens (input / output) for cost visibility
const MODEL_PRICING_PER_1M: Record<string, { in: number; out: number }> = {
  'gpt-4o-mini': { in: 0.15, out: 0.6 },
  'gpt-4o': { in: 2.5, out: 10.0 },
  'gpt-4.1-mini': { in: 0.4, out: 1.6 },
  'claude-3-5-haiku-latest': { in: 0.8, out: 4.0 },
  'claude-3-5-sonnet-latest': { in: 3.0, out: 15.0 },
  'gemini-2.5-flash': { in: 0.15, out: 0.6 },
  'gemini-2.0-flash': { in: 0.1, out: 0.4 },
  'heuristic-v1': { in: 0, out: 0 },
};

export function estimateCostUsd(model: string, promptTokens: number, completionTokens: number): number {
  const pricing = MODEL_PRICING_PER_1M[model] ?? { in: 0.25, out: 1.0 };
  const cost = (promptTokens / 1_000_000) * pricing.in + (completionTokens / 1_000_000) * pricing.out;
  return Number(cost.toFixed(6));
}

export function approxTokenCount(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function addTokenUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    estimatedCostUsd: Number((a.estimatedCostUsd + b.estimatedCostUsd).toFixed(6)),
  };
}

export function emptyTokenUsage(): TokenUsage {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };
}

// =============================================================================
// LocalHeuristicChatModel: Deterministic LangChain BaseChatModel for Offline/CI
// =============================================================================

const TOKEN_SYNONYMS: Record<string, string[]> = {
  src: ['source', 'from', 'origin', 'departure', 'city'],
  source: ['src', 'from', 'origin'],
  dest: ['destination', 'to', 'arrival', 'drop'],
  dst: ['destination', 'to', 'arrival'],
  destination: ['dest', 'dst', 'to'],
  btn: ['button', 'submit', 'search'],
  search: ['find', 'buses', 'submit', 'query'],
  login: ['signin', 'sign', 'account', 'auth'],
  signin: ['login', 'account'],
  chk: ['checkbox', 'check', 'filter'],
  ac: ['air', 'conditioned', 'checkbox', 'filter'],
  sleeper: ['checkbox', 'filter', 'berth'],
  seat: ['seats', 'layout', 'view'],
  seats: ['seat', 'view'],
  price: ['fare', 'sort', 'cost'],
  pwd: ['password', 'pass'],
  email: ['mail', 'user', 'username'],
  nav: ['navigation', 'link', 'menu'],
};

const GENERIC_FILLER_TOKENS = new Set([
  'button',
  'btn',
  'link',
  'input',
  'textbox',
  'combobox',
  'searchbox',
  'checkbox',
  'chk',
  'radio',
  'switch',
  'field',
  'box',
  'element',
  'item',
  'control',
  'select',
  'click',
  'fill',
  'enter',
  'type',
  'check',
  'uncheck',
  'press',
  'hover',
  'assert',
  'visible',
  'submit',
  'the',
  'into',
  'for',
  'in',
  'on',
  'at',
  'of',
  'with',
  'and',
  'or',
  'page',
  'old',
  'new',
  'stale',
  'broken',
  'legacy',
  'deprecated',
  'drifted',
]);

function tokenizeRaw(text: string): string[] {
  return text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
}

function tokenize(text: string): string[] {
  const expanded = tokenizeRaw(text);
  const out = new Set<string>(expanded);
  for (const tok of expanded) {
    for (const syn of TOKEN_SYNONYMS[tok] ?? []) {
      out.add(syn);
    }
  }
  return Array.from(out);
}

export interface LocalHeuristicOptions extends BaseChatModelParams {
  modelName?: string;
}

export class LocalHeuristicChatModel extends BaseChatModel {
  modelName: string;

  constructor(fields?: LocalHeuristicOptions) {
    super(fields ?? {});
    this.modelName = fields?.modelName ?? 'heuristic-v1';
  }

  _llmType(): string {
    return 'local-heuristic';
  }

  async _generate(
    messages: BaseMessage[],
    _options: this['ParsedCallOptions'],
    _runManager?: CallbackManagerForLLMRun,
  ): Promise<ChatResult> {
    const fullPrompt = messages
      .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
      .join('\n');

    let jsonPayload: unknown;
    if (fullPrompt.includes('"task":"HEAL_LOCATOR"') || fullPrompt.includes('BROKEN_SELECTOR:')) {
      jsonPayload = this.solveHealingPrompt(fullPrompt);
    } else if (fullPrompt.includes('"task":"SPEC_TO_PR_SUPERVISOR"')) {
      jsonPayload = this.solveSpecToPrSupervisor(fullPrompt);
    } else if (fullPrompt.includes('"task":"SPEC_TO_PR_PLAN"')) {
      jsonPayload = this.solveSpecToPrPlan(fullPrompt);
    } else if (fullPrompt.includes('"task":"SPEC_TO_PR_API_TESTS"')) {
      jsonPayload = this.solveSpecToPrApiTests(fullPrompt);
    } else if (fullPrompt.includes('"task":"SPEC_TO_PR_UI_TESTS"')) {
      jsonPayload = this.solveSpecToPrUiTests(fullPrompt);
    } else if (fullPrompt.includes('"task":"SPEC_TO_PR_FIX"')) {
      jsonPayload = this.solveSpecToPrFix(fullPrompt);
    } else {
      jsonPayload = this.solvePlanningPrompt(fullPrompt);
    }

    const content = JSON.stringify(jsonPayload);
    const promptTokens = approxTokenCount(fullPrompt);
    const completionTokens = approxTokenCount(content);

    const aiMessage = new AIMessage({
      content,
      usage_metadata: {
        input_tokens: promptTokens,
        output_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    });

    return {
      generations: [
        {
          text: content,
          message: aiMessage,
        },
      ],
      llmOutput: {
        tokenUsage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
      },
    };
  }

  private solveHealingPrompt(prompt: string): HealingProposal {
    const brokenSelector = extractField(prompt, 'BROKEN_SELECTOR:') || '';
    const action = extractField(prompt, 'INTENDED_ACTION:') || 'click';
    const intent = extractField(prompt, 'USER_INTENT:') || '';
    const feedback = extractField(prompt, 'PREVIOUS_ATTEMPT_FEEDBACK:') || '';
    const snapshot = extractBlock(prompt, 'ACCESSIBILITY_SNAPSHOT_START', 'ACCESSIBILITY_SNAPSHOT_END');

    const elements = SnapshotAnalyzer.parseAriaSnapshot(snapshot);
    const rawQueryTokens = tokenizeRaw(`${brokenSelector} ${intent}`).filter(
      (t) => !GENERIC_FILLER_TOKENS.has(t),
    );
    const expandedQueryTokens = Array.from(
      new Set([
        ...rawQueryTokens,
        ...rawQueryTokens.flatMap((t) =>
          (TOKEN_SYNONYMS[t] ?? []).filter((syn) => !GENERIC_FILLER_TOKENS.has(syn)),
        ),
      ]),
    );

    const rejectedRefs = new Set<string>();
    const rejMatches = feedback.matchAll(/ref=(e\d+)/g);
    for (const m of rejMatches) rejectedRefs.add(m[1]);

    const INPUT_ROLES = new Set(['textbox', 'combobox', 'searchbox', 'spinbutton']);
    const CHECK_ROLES = new Set(['checkbox', 'switch', 'radio']);

    const scored: Array<{ el: AccessibilityElement; score: number; identityOverlap: number }> = [];

    for (const el of elements) {
      if (rejectedRefs.has(el.ref)) continue;
      if (el.role === 'generic' && !el.name && !el.rawLine.includes('cursor=pointer')) continue;

      if (action === 'fill' && !INPUT_ROLES.has(el.role)) continue;
      if ((action === 'check' || action === 'uncheck') && !CHECK_ROLES.has(el.role)) continue;

      let roleBonus = 0;
      if (action === 'fill' && INPUT_ROLES.has(el.role)) roleBonus = 6;
      else if ((action === 'check' || action === 'uncheck') && CHECK_ROLES.has(el.role)) roleBonus = 6;
      else if (action === 'selectOption' && ['combobox', 'listbox'].includes(el.role)) roleBonus = 6;
      else if (action === 'click') {
        if (['button', 'link', 'menuitem', 'tab', 'option'].includes(el.role)) roleBonus = 5;
        else if (el.rawLine.includes('cursor=pointer')) roleBonus = 3;
      } else if ((action === 'assertVisible' || action === 'assertText') && (el.name || el.placeholder)) {
        roleBonus = 2;
      }

      const rawElIdentity = tokenizeRaw(`${el.name ?? ''} ${el.placeholder ?? ''} ${el.url ?? ''}`);
      const expandedElIdentity = tokenize(`${el.name ?? ''} ${el.placeholder ?? ''} ${el.url ?? ''}`);

      let identityOverlap = 0;
      for (const qt of expandedQueryTokens) {
        if (qt === 'to' && !INPUT_ROLES.has(el.role)) continue;
        if (rawElIdentity.includes(qt)) {
          identityOverlap += 4;
        } else if (expandedElIdentity.includes(qt)) {
          identityOverlap += 3;
        } else if (
          qt.length >= 3 &&
          rawElIdentity.some((et) => et.length >= 3 && (et.includes(qt) || qt.includes(et)))
        ) {
          identityOverlap += 2;
        }
      }

      const lowerName = (el.name ?? '').toLowerCase();
      const lowerIntent = intent.toLowerCase();
      if (lowerName && lowerIntent.includes(lowerName)) {
        identityOverlap += 5;
      }

      if (identityOverlap === 0) continue;

      scored.push({
        el,
        score: roleBonus + identityOverlap,
        identityOverlap,
      });
    }

    if (scored.length === 0) {
      return {
        targetRef: '',
        role: 'none',
        suggestedPlaywrightCode: '',
        confidence: 0,
        rationale: `No matching accessibility element found for "${brokenSelector}" (${intent || action}).`,
      };
    }

    scored.sort((a, b) => b.score - a.score);
    const best = scored[0];
    if (best.score < 6) {
      return {
        targetRef: '',
        role: 'none',
        suggestedPlaywrightCode: '',
        confidence: 0,
        rationale: `Low semantic match score (${best.score}) for "${brokenSelector}" (${intent || action}); refusing to guess.`,
      };
    }

    const tiedCandidates = scored.filter(
      (item) =>
        item.score === best.score ||
        (best.score - item.score <= 1 &&
          item.el.role === best.el.role &&
          (item.el.name ?? '').toLowerCase() === (best.el.name ?? '').toLowerCase()),
    );

    if (tiedCandidates.length > 1) {
      const refs = tiedCandidates.map((c) => c.el.ref);
      return {
        targetRef: '',
        role: best.el.role,
        accessibleName: best.el.name,
        suggestedPlaywrightCode: '',
        confidence: 0,
        ambiguousRefs: refs,
        rationale: `Ambiguous match: ${tiedCandidates.length} accessibility elements (${refs.map((r) => `[${r}]`).join(', ')}) match "${intent || brokenSelector}".`,
      };
    }

    const bestEl = best.el;
    const suggestedCode = bestEl.name
      ? `page.getByRole('${bestEl.role}', { name: '${bestEl.name.replace(/'/g, "\\'")}' })`
      : bestEl.placeholder
        ? `page.getByPlaceholder('${bestEl.placeholder.replace(/'/g, "\\'")}')`
        : `page.locator('aria-ref=${bestEl.ref}')`;

    const normalizedConfidence = Math.max(0.65, Math.min(0.98, 0.55 + Math.max(0, best.score) * 0.03));

    return {
      targetRef: bestEl.ref,
      role: bestEl.role,
      accessibleName: bestEl.name,
      suggestedPlaywrightCode: suggestedCode,
      confidence: Number(normalizedConfidence.toFixed(2)),
      rationale: `Matched broken selector "${brokenSelector}" (${intent || action}) to accessibility node [${bestEl.ref}] ${bestEl.role}${bestEl.name ? ` "${bestEl.name}"` : ''}.`,
    };
  }

  private solvePlanningPrompt(prompt: string): PlannedStep {
    const story = extractBlock(prompt, 'USER_STORY_START', 'USER_STORY_END');
    const historyBlock = extractBlock(prompt, 'EXECUTED_STEPS_START', 'EXECUTED_STEPS_END');
    const currentUrl = extractField(prompt, 'CURRENT_URL:') || '';
    const snapshot = extractBlock(prompt, 'ACCESSIBILITY_SNAPSHOT_START', 'ACCESSIBILITY_SNAPSHOT_END');

    const elements = SnapshotAnalyzer.parseAriaSnapshot(snapshot);
    const executedLines = historyBlock
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const executedText = executedLines.join('\n').toLowerCase();

    // Parse story clauses/steps into ordered goals
    const clauses = parseStoryClauses(story);

    for (const clause of clauses) {
      const clauseKey = clause.key.toLowerCase();
      if (executedText.includes(clauseKey)) {
        continue;
      }

      if (clause.type === 'fill') {
        const target = findBestElement(elements, ['textbox', 'combobox', 'searchbox'], clause.targetHint);
        if (target) {
          return {
            done: false,
            thought: `Story requests entering "${clause.value}" into ${clause.targetHint}. Found [${target.ref}] ${target.role} "${target.name ?? target.placeholder ?? ''}".`,
            action: 'fill',
            targetRef: target.ref,
            targetDescription: `[${clause.key}] Fill ${target.name ?? target.placeholder ?? clause.targetHint}`,
            value: clause.value,
          };
        }
      }

      if (clause.type === 'check') {
        const target = findBestElement(elements, ['checkbox', 'switch', 'radio'], clause.targetHint);
        if (target) {
          return {
            done: false,
            thought: `Story requests toggling checkbox/filter "${clause.targetHint}". Found [${target.ref}].`,
            action: 'check',
            targetRef: target.ref,
            targetDescription: `[${clause.key}] Check ${target.name ?? clause.targetHint}`,
          };
        }
      }

      if (clause.type === 'click') {
        const target = findBestElement(elements, ['button', 'link', 'menuitem', 'tab'], clause.targetHint);
        if (target) {
          return {
            done: false,
            thought: `Story requests clicking "${clause.targetHint}". Found [${target.ref}] ${target.role} "${target.name ?? ''}".`,
            action: 'click',
            targetRef: target.ref,
            targetDescription: `[${clause.key}] Click ${target.name ?? clause.targetHint}`,
          };
        }
      }

      if (clause.type === 'assertUrl') {
        if (currentUrl.toLowerCase().includes(clause.value.toLowerCase())) {
          return {
            done: false,
            thought: `Current URL "${currentUrl}" matches expected fragment "${clause.value}". Recording assertion.`,
            action: 'assertUrl',
            targetDescription: `[${clause.key}] Verify URL contains "${clause.value}"`,
            value: clause.value,
          };
        }
      }

      if (clause.type === 'assertText' || clause.type === 'assertVisible') {
        const target = findBestElement(
          elements,
          ['heading', 'button', 'link', 'text', 'generic', 'listitem', 'checkbox', 'textbox'],
          clause.value || clause.targetHint,
        );
        if (target) {
          return {
            done: false,
            thought: `Verifying "${clause.value || clause.targetHint}" is visible on the page at [${target.ref}].`,
            action: clause.type,
            targetRef: target.ref,
            targetDescription: `[${clause.key}] Verify ${clause.value || clause.targetHint}`,
            value: clause.value,
          };
        }
      }
    }

    return {
      done: true,
      thought: 'All user story actions and assertions have been executed and verified.',
      action: 'finish',
      targetDescription: 'User story flow completed',
    };
  }

  private solveSpecToPrPlan(prompt: string) {
    const ticket = extractBlock(prompt, 'TICKET_START', 'TICKET_END');
    const spec = extractBlock(prompt, 'SPEC_START', 'SPEC_END');
    const pathMatch = spec.match(/^\s{2}(\/[a-zA-Z0-9_\/-]+):/m);
    const endpoint = pathMatch ? pathMatch[1] : '/search';

    return {
      scenarios: [
        {
          title: `API Positive: GET ${endpoint} returns matching results`,
          type: 'positive',
          layer: 'api',
          steps: [`Send valid GET request to ${endpoint} with valid query params`],
          expected: 'HTTP 200 with valid JSON response body',
        },
        {
          title: `API Negative: GET ${endpoint} rejects missing required parameters`,
          type: 'negative',
          layer: 'api',
          steps: [`Send GET request to ${endpoint} without required parameters`],
          expected: 'HTTP 400 error payload',
        },
        {
          title: `API Security: GET ${endpoint} safely handles XSS/SQLi payload without 500`,
          type: 'security',
          layer: 'api',
          steps: [`Send GET request to ${endpoint} with script-tag query input`],
          expected: 'Non-500 response and unreflected HTML script tag',
        },
        {
          title: `UI Positive: ${ticket.split('\n')[0]?.slice(0, 60) || 'Submit primary form flow'}`,
          type: 'positive',
          layer: 'ui',
          steps: ['Open target page', 'Fill inputs observed in snapshot', 'Click primary submit button'],
          expected: 'Result content is rendered and visible',
        },
        {
          title: 'UI Boundary: Page renders semantic interactive controls cleanly',
          type: 'boundary',
          layer: 'ui',
          steps: ['Inspect page interactive roles and labels'],
          expected: 'Key interactive controls remain visible and enabled',
        },
      ],
    };
  }

  private solveSpecToPrApiTests(prompt: string) {
    const spec = extractBlock(prompt, 'SPEC_START', 'SPEC_END');
    const pathMatch = spec.match(/^\s{2}(\/[a-zA-Z0-9_\/-]+):/m);
    const endpoint = pathMatch ? pathMatch[1] : '/search';

    const content = `import { test, expect } from '@playwright/test';

const API_URL = (process.env.API_URL || '').replace(/\\/$/, '');

test.describe('Generated API Tests for ${endpoint}', () => {
  test('positive: valid request returns 200 JSON', async ({ request }) => {
    const res = await request.get(\`\${API_URL}${endpoint}?from=Mumbai&to=Pune\`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body).toBeTruthy();
  });

  test('negative: missing parameters returns 400', async ({ request }) => {
    const res = await request.get(\`\${API_URL}${endpoint}\`);
    expect(res.status()).toBeGreaterThanOrEqual(400);
    expect(res.status()).toBeLessThan(500);
  });

  test('security: injection payload does not cause 500 or raw reflection', async ({ request }) => {
    const payload = '<script>alert(1)</script>';
    const res = await request.get(\`\${API_URL}${endpoint}?from=\${encodeURIComponent(payload)}&to=Pune\`);
    expect(res.status()).toBeLessThan(500);
    const text = await res.text();
    expect(text).not.toContain('<script>alert(1)</script>');
  });
});
`;
    return {
      files: [{ path: 'tests/api/generated.api.spec.ts', content }],
    };
  }

  private solveSpecToPrUiTests(prompt: string) {
    const snapshot = extractBlock(prompt, 'SNAPSHOTS_START', 'SNAPSHOTS_END');
    const pageMatches = [...snapshot.matchAll(/^PAGE\s+(\S+)/gm)].map((m) => m[1]);
    const targetPath = pageMatches[0] || '/';
    const elements = SnapshotAnalyzer.parseAriaSnapshot(snapshot);

    const inputs = elements.filter((e) => ['textbox', 'combobox', 'searchbox'].includes(e.role) && e.name);
    const buttons = elements.filter((e) => e.role === 'button' && e.name);

    const fillLines = inputs.slice(0, 2).map((inp, idx) => {
      const val = idx === 0 ? 'Mumbai' : 'Pune';
      const safeName = (inp.name || '').replace(/'/g, "\\'");
      return `    await this.page.getByRole('${inp.role}', { name: '${safeName}' }).fill('${val}');`;
    });

    const btn = buttons[0];
    const clickLine = btn?.name
      ? `    await this.page.getByRole('button', { name: '${btn.name.replace(/'/g, "\\'")}' }).click();`
      : '';

    const pageObjCode = `import { Page, expect } from '@playwright/test';

export class GeneratedPage {
  constructor(private readonly page: Page) {}

  async open(): Promise<void> {
    await this.page.goto('${targetPath}', { waitUntil: 'domcontentloaded' });
  }

  async performPrimaryFlow(): Promise<void> {
${fillLines.join('\n') || '    // No text inputs detected'}
${clickLine || '    // No primary button detected'}
  }

  async verifyLoaded(): Promise<void> {
    await expect(this.page.locator('body')).toBeVisible();
  }
}
`;

    const uiSpecCode = `import { test, expect } from '@playwright/test';
import { GeneratedPage } from '../../pages/GeneratedPage';

test.describe('Generated UI Tests for ${targetPath}', () => {
  test('positive: user can complete primary flow', async ({ page }) => {
    const pom = new GeneratedPage(page);
    await pom.open();
    await pom.verifyLoaded();
    await pom.performPrimaryFlow();
    await expect(page.locator('body')).toBeVisible();
  });

  test('boundary: page renders main region', async ({ page }) => {
    const pom = new GeneratedPage(page);
    await pom.open();
    await expect(page.locator('body')).not.toBeEmpty();
  });
});
`;

    return {
      files: [
        { path: 'pages/GeneratedPage.ts', content: pageObjCode },
        { path: 'tests/ui/generated.ui.spec.ts', content: uiSpecCode },
      ],
    };
  }

  private solveSpecToPrSupervisor(prompt: string) {
    const rawState = extractField(prompt, 'SUPERVISOR_STATE:') || '{}';
    const st = JSON.parse(rawState) as {
      hasPlan?: boolean;
      needsApi?: boolean;
      hasApiFiles?: boolean;
      needsUi?: boolean;
      hasUiFiles?: boolean;
      hasExecuted?: boolean;
      passed?: boolean;
      attempts?: number;
      maxFixes?: number;
      retry?: boolean;
      reviewed?: boolean;
    };

    if (!st.hasPlan) {
      return { nextWorker: 'planner', reason: 'No test scenarios planned yet.' };
    }
    if (st.needsApi && !st.hasApiFiles) {
      return { nextWorker: 'apiGenerator', reason: 'API scenarios planned; generating API tests.' };
    }
    if (st.needsUi && !st.hasUiFiles) {
      return { nextWorker: 'uiGenerator', reason: 'UI scenarios planned; generating POM & UI tests.' };
    }
    if (!st.hasExecuted) {
      return { nextWorker: 'executor', reason: 'Tests ready; executing Playwright suite.' };
    }
    if (!st.passed && (st.attempts ?? 0) < (st.maxFixes ?? 3) && st.retry !== false) {
      return {
        nextWorker: 'fixer',
        reason: `Tests failed (attempt ${st.attempts ?? 0}/${st.maxFixes ?? 3}); routing to Fixer Agent.`,
      };
    }
    if (!st.reviewed) {
      return { nextWorker: 'review', reason: 'Execution finished; routing to HITL review gate.' };
    }
    return { nextWorker: 'end', reason: 'Workflow complete.' };
  }

  private solveSpecToPrFix(prompt: string) {
    const log = extractBlock(prompt, 'LOG_START', 'LOG_END');
    const filesRaw = extractField(prompt, 'FILES:') || '{}';
    const filesMap = JSON.parse(filesRaw) as Record<string, string>;
    const bugs: string[] = [];

    if (/Received:\s*5\d\d|status.*500/i.test(log)) {
      bugs.push('API returned HTTP 5xx server error during test execution.');
      return { productBugs: bugs, files: [] };
    }

    // Attempt deterministic repair of a broken Playwright locator from error-context snapshot
    const waitMatch = log.match(/waiting for locator\(['"`]([^'"`]+)['"`]\)/);
    if (waitMatch) {
      const brokenSel = waitMatch[1];
      const repairedFiles: Array<{ path: string; content: string }> = [];

      // Look for semantic elements in Playwright error-context Page snapshot YAML
      const snapMatches = [...log.matchAll(/-\s+(button|textbox|combobox|link|checkbox)\s+"([^"]+)"/g)];
      const queryTokens = tokenizeRaw(brokenSel).filter((t) => !GENERIC_FILLER_TOKENS.has(t));
      let bestMatch: { role: string; name: string; score: number } | null = null;

      for (const m of snapMatches) {
        const role = m[1];
        const name = m[2];
        const nameTokens = tokenizeRaw(name);
        let score = 0;
        for (const qt of queryTokens) {
          if (nameTokens.includes(qt)) score += 4;
          else if (nameTokens.some((nt) => nt.includes(qt) || qt.includes(nt))) score += 2;
        }
        if (score > 0 && (!bestMatch || score > bestMatch.score)) {
          bestMatch = { role, name, score };
        }
      }

      if (bestMatch) {
        const replacement = `getByRole('${bestMatch.role}', { name: '${bestMatch.name.replace(/'/g, "\\'")}' })`;
        for (const [filePath, content] of Object.entries(filesMap)) {
          if (content.includes(brokenSel)) {
            const escaped = brokenSel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const updated = content.replace(
              new RegExp(`locator\\(['"\`]${escaped}['"\`]\\)`, 'g'),
              replacement,
            );
            if (updated !== content) {
              repairedFiles.push({ path: filePath, content: updated });
            }
          }
        }
      }

      if (repairedFiles.length > 0) {
        return { productBugs: [], files: repairedFiles };
      }
    }

    return {
      productBugs: bugs,
      files: [],
    };
  }
}

interface StoryClause {
  key: string;
  type: 'fill' | 'click' | 'check' | 'assertVisible' | 'assertText' | 'assertUrl';
  targetHint: string;
  value: string;
}

function parseStoryClauses(story: string): StoryClause[] {
  const clauses: StoryClause[] = [];
  const lines = story
    .split(/\n|;|(?:\.\s+)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);

  lines.forEach((raw, idx) => {
    const key = `step-${idx + 1}`;
    // Pattern: enter/type/fill "VALUE" into/in TARGET
    const fillMatch =
      raw.match(/(?:enter|type|fill|input)\s+["']([^"']+)["']\s+(?:in|into|for)\s+(?:the\s+)?(.+)/i) ||
      raw.match(/(?:fill|set)\s+(?:the\s+)?(.+?)\s+(?:with|to|as)\s+["']([^"']+)["']/i);
    if (fillMatch) {
      if (/^(?:fill|set)\s+/i.test(raw) && !raw.match(/^(?:fill)\s+["']/i)) {
        clauses.push({ key, type: 'fill', targetHint: fillMatch[1].trim(), value: fillMatch[2].trim() });
      } else {
        clauses.push({ key, type: 'fill', value: fillMatch[1].trim(), targetHint: fillMatch[2].trim() });
      }
      return;
    }

    // Pattern: check/select/enable checkbox TARGET
    const checkMatch = raw.match(/(?:check|toggle|enable)\s+(?:the\s+)?(.+)/i);
    if (checkMatch) {
      clauses.push({ key, type: 'check', targetHint: checkMatch[1].trim(), value: '' });
      return;
    }

    // Pattern: click/press/submit TARGET
    const clickMatch = raw.match(/(?:click|press|tap|open|select|submit)\s+(?:on\s+)?(?:the\s+)?(.+)/i);
    if (clickMatch) {
      clauses.push({ key, type: 'click', targetHint: clickMatch[1].replace(/["']/g, '').trim(), value: '' });
      return;
    }

    // Pattern: verify/assert/see URL contains X
    const urlMatch = raw.match(/(?:url|navigate|redirect).*?(?:contains|includes|matches|to)\s+["']?([a-zA-Z0-9_\/-]+)["']?/i);
    if (urlMatch) {
      clauses.push({ key, type: 'assertUrl', targetHint: 'url', value: urlMatch[1].trim() });
      return;
    }

    // Pattern: verify/see/assert "TEXT" or TARGET
    const assertMatch = raw.match(/(?:verify|assert|confirm|check|see|expect)\s+(?:that\s+)?(?:the\s+)?(.+)/i);
    if (assertMatch) {
      const quoted = assertMatch[1].match(/["']([^"']+)["']/);
      const isVisibilityAssert = /\b(is\s+visible|is\s+displayed|appears)\b/i.test(assertMatch[1]);
      const val = quoted ? quoted[1] : assertMatch[1].replace(/is visible|appears|is displayed|on the page/gi, '').trim();
      clauses.push({
        key,
        type: isVisibilityAssert || !quoted ? 'assertVisible' : 'assertText',
        targetHint: val,
        value: val,
      });
    }
  });

  return clauses;
}

function findBestElement(
  elements: AccessibilityElement[],
  preferredRoles: string[],
  hint: string,
): AccessibilityElement | null {
  const hintTokens = tokenize(hint);
  let best: AccessibilityElement | null = null;
  let bestScore = 0;

  for (const el of elements) {
    let score = preferredRoles.includes(el.role) ? 4 : 0;
    const textPool = `${el.name ?? ''} ${el.placeholder ?? ''} ${el.url ?? ''} ${el.rawLine}`;
    const elTokens = tokenize(textPool);

    let tokenHits = 0;
    for (const ht of hintTokens) {
      if (elTokens.includes(ht)) tokenHits += 4;
      else if (elTokens.some((et) => et.includes(ht) || ht.includes(et))) tokenHits += 2;
    }

    if (tokenHits === 0) continue;
    score += tokenHits;

    if (el.name && hint.toLowerCase().includes(el.name.toLowerCase())) {
      score += 5;
    }
    if (el.placeholder && hint.toLowerCase().includes(el.placeholder.toLowerCase())) {
      score += 4;
    }

    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return best;
}

function extractField(text: string, prefix: string): string | undefined {
  const regex = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(.*)$`, 'm');
  const m = text.match(regex);
  return m ? m[1].trim() : undefined;
}

function extractBlock(text: string, startMarker: string, endMarker: string): string {
  const startIdx = text.indexOf(startMarker);
  const endIdx = text.indexOf(endMarker);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) return '';
  return text.slice(startIdx + startMarker.length, endIdx).trim();
}

// =============================================================================
// Provider Factory & Structured Invocation Helper
// =============================================================================

export interface ResolvedLLM {
  provider: LLMProviderName;
  modelName: string;
  model: BaseChatModel;
}

export function resolveLLM(explicitProvider?: LLMProviderName, explicitModel?: string): ResolvedLLM {
  const envProvider = (process.env.AGENT_LLM_PROVIDER || '').toLowerCase() as LLMProviderName | '';
  let provider: LLMProviderName;

  if (explicitProvider) {
    provider = explicitProvider;
  } else if (envProvider && ['openai', 'anthropic', 'google', 'local-heuristic'].includes(envProvider)) {
    provider = envProvider as LLMProviderName;
  } else if (process.env.OPENAI_API_KEY) {
    provider = 'openai';
  } else if (process.env.ANTHROPIC_API_KEY) {
    provider = 'anthropic';
  } else if (process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY) {
    provider = 'google';
  } else {
    provider = 'local-heuristic';
  }

  if (provider === 'openai') {
    if (!process.env.OPENAI_API_KEY) {
      throw new Error('OPENAI_API_KEY is required when provider is "openai".');
    }
    const modelName = explicitModel || process.env.AGENT_LLM_MODEL || 'gpt-4o-mini';
    const model = new ChatOpenAI({
      model: modelName,
      temperature: 0,
      configuration: process.env.OPENAI_BASE_URL ? { baseURL: process.env.OPENAI_BASE_URL } : undefined,
    });
    return { provider, modelName, model };
  }

  if (provider === 'anthropic') {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error('ANTHROPIC_API_KEY is required when provider is "anthropic".');
    }
    const modelName = explicitModel || process.env.AGENT_LLM_MODEL || 'claude-3-5-haiku-latest';
    const model = new ChatAnthropic({
      model: modelName,
      temperature: 0,
    });
    return { provider, modelName, model };
  }

  if (provider === 'google') {
    const apiKey = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('GOOGLE_API_KEY or GEMINI_API_KEY is required when provider is "google".');
    }
    const modelName = explicitModel || process.env.AGENT_LLM_MODEL || 'gemini-2.5-flash';
    const model = new ChatGoogleGenerativeAI({
      model: modelName,
      apiKey,
      temperature: 0,
    });
    return { provider, modelName, model };
  }

  const modelName = explicitModel || 'heuristic-v1';
  return {
    provider: 'local-heuristic',
    modelName,
    model: new LocalHeuristicChatModel({ modelName }),
  };
}

export async function invokeStructuredLLM<T extends z.ZodTypeAny>(
  resolved: ResolvedLLM,
  schema: T,
  systemPrompt: string,
  userPrompt: string,
): Promise<{ data: z.infer<T>; tokenUsage: TokenUsage; latencyMs: number }> {
  const start = Date.now();
  const messages = [new SystemMessage(systemPrompt), new HumanMessage(userPrompt)];

  let rawResponse: AIMessage | undefined;
  let parsed: z.infer<T>;

  if (resolved.provider === 'local-heuristic') {
    const res = await resolved.model.invoke(messages);
    rawResponse = res as AIMessage;
    const text = typeof res.content === 'string' ? res.content : JSON.stringify(res.content);
    parsed = schema.parse(JSON.parse(text));
  } else {
    // Use LangChain structured output with raw AIMessage for accurate token telemetry
    try {
      const structured = (resolved.model as any).withStructuredOutput(schema, { includeRaw: true });
      const out = await structured.invoke(messages);
      rawResponse = out.raw as AIMessage;
      parsed = schema.parse(out.parsed);
    } catch {
      // Fallback: raw JSON prompt parsing
      const res = await resolved.model.invoke([
        new SystemMessage(
          `${systemPrompt}\n\nIMPORTANT: Respond with valid JSON only (no markdown fences).`,
        ),
        new HumanMessage(userPrompt),
      ]);
      rawResponse = res as AIMessage;
      const text = typeof res.content === 'string' ? res.content : JSON.stringify(res.content);
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        throw new Error(`LLM did not return valid JSON: ${text.slice(0, 200)}`);
      }
      parsed = schema.parse(JSON.parse(jsonMatch[0]));
    }
  }

  const latencyMs = Date.now() - start;
  const usageMeta = (rawResponse as any)?.usage_metadata;
  const respUsage = (rawResponse as any)?.response_metadata?.tokenUsage;

  const promptTokens =
    usageMeta?.input_tokens ?? respUsage?.promptTokens ?? approxTokenCount(`${systemPrompt}\n${userPrompt}`);
  const completionTokens =
    usageMeta?.output_tokens ??
    respUsage?.completionTokens ??
    approxTokenCount(JSON.stringify(parsed));
  const totalTokens = usageMeta?.total_tokens ?? promptTokens + completionTokens;

  return {
    data: parsed,
    tokenUsage: {
      promptTokens,
      completionTokens,
      totalTokens,
      estimatedCostUsd: estimateCostUsd(resolved.modelName, promptTokens, completionTokens),
    },
    latencyMs,
  };
}

export { HealingProposalSchema, PlannedStepSchema };
