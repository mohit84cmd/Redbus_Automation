// =============================================================================
// self-healing-harness.spec.ts
// End-to-End Verification of Self-Healing Accessibility-Tree Fallback &
// Generate-Then-Freeze LangGraph Harness
// =============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage } from '@langchain/core/messages';
import { test, expect } from '../../src/agent-harness/playwright/healingFixture';
import { MockApiManager } from '../utils/MockApiManager';
import { GenerateAndFreezeGraph } from '../../src/agent-harness/graphs/GenerateAndFreezeGraph';
import { SelfHealingGraph } from '../../src/agent-harness/graphs/SelfHealingGraph';
import { resolveLLM } from '../../src/agent-harness/llm/LLMProvider';

test.describe('🤖 Self-Healing AI Harness & Generate-Then-Freeze @smoke @agent', () => {
  test.use({ storageState: undefined });

  test('SH-001 | Heals broken DOM locators via Accessibility-Tree Fallback and logs PR diffs', async ({
    page,
    healingPage,
    agentMetrics,
  }) => {
    await MockApiManager.injectFullMockSuite(page);
    await page.goto('https://www.redbus.in', { waitUntil: 'domcontentloaded' });

    // Intentionally broken/drifted selectors simulating production DOM changes
    const srcHeal = await healingPage.fill('.drifted-source-box___xyz', 'Mumbai', {
      intent: 'Enter source city into From input',
    });
    expect(srcHeal).not.toBeNull();
    expect(srcHeal!.healed).toBe(true);
    expect(srcHeal!.actionSucceeded).toBe(true);
    expect(srcHeal!.prDiff?.unifiedDiff).toContain('--- a/');
    expect(srcHeal!.prDiff?.unifiedDiff).toContain('+++ b/');

    const destHeal = await healingPage.fill('input#deprecated_destination', 'Pune', {
      intent: 'Enter destination city into To input',
    });
    expect(destHeal!.healed).toBe(true);

    const btnHeal = await healingPage.click('.searchButtonWrapper___999old', {
      intent: 'Click Search buses button',
    });
    expect(btnHeal!.healed).toBe(true);

    await expect(page).toHaveURL(/bus-tickets/i);

    // Healthy primary selector should succeed with 0 healing tokens
    const healthyCheck = await healingPage.check('input[aria-label="AC"]', {
      intent: 'Check AC filter',
    });
    expect(healthyCheck).toBeNull();

    const summary = agentMetrics.computeMetrics();
    expect(summary.healing.totalHealingAttempts).toBe(3);
    expect(summary.healing.verifiedActions).toBe(3);
    expect(summary.healing.accuracyPercent).toBe(100);
    expect(summary.tokens.totalTokens).toBeGreaterThan(0);
    expect(summary.prDiffsCount).toBe(3);
  });

  test('SH-002 | Explores user story via LangGraph and freezes deterministic TypeScript spec', async ({
    page,
    agentMetrics,
  }) => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'frozen-specs-'));
    const llm = resolveLLM('local-heuristic');
    const graph = new GenerateAndFreezeGraph({
      llm,
      frozenOutDir: tmpOut,
      verifyFrozen: false,
    });

    const result = await graph.exploreAndFreeze(page, {
      id: 'story-e2e-freeze',
      title: 'RedBus Search & Freeze',
      startUrl: 'https://www.redbus.in',
      mockMode: true,
      tags: ['@smoke', '@frozen'],
      story: [
        'Enter "Mumbai" into Source City.',
        'Enter "Pune" into Destination City.',
        'Click the Search buses button.',
        'Verify URL contains "bus-tickets".',
        'Verify "View Seats" is visible.',
      ].join('\n'),
    });

    agentMetrics.recordExplorationResult(result);

    expect(result.success).toBe(true);
    expect(result.steps.length).toBeGreaterThanOrEqual(5);
    expect(result.frozenSpecPath).toBeTruthy();
    expect(fs.existsSync(result.frozenSpecPath!)).toBe(true);

    const frozenContent = fs.readFileSync(result.frozenSpecPath!, 'utf-8');
    expect(frozenContent).toContain("import { test, expect } from '@playwright/test'");
    expect(frozenContent).toContain(".fill('Mumbai')");
    expect(frozenContent).toContain(".fill('Pune')");
    expect(frozenContent).toContain('.click()');
    expect(frozenContent).toContain('toHaveURL(/bus-tickets/i)');
    // Verify frozen code contains zero LLM/LangGraph imports
    expect(frozenContent).not.toContain('@langchain');
    expect(frozenContent).not.toContain('SelfHealingPage');

    fs.rmSync(tmpOut, { recursive: true, force: true });
  });

  test('SH-003 | Fails when nothing in the accessibility tree matches the broken selector', async ({
    page,
    healingPage,
    agentMetrics,
  }) => {
    await MockApiManager.injectFullMockSuite(page);
    await page.goto('https://www.redbus.in', { waitUntil: 'domcontentloaded' });

    await expect(
      healingPage.click('.nonexistent-checkout-btn', {
        intent: 'Click Proceed to Checkout button',
        timeoutMs: 500,
      }),
    ).rejects.toThrow(/No matching accessibility element|could not recover/i);

    const history = healingPage.getHealingHistory();
    expect(history).toHaveLength(1);
    expect(history[0].healed).toBe(false);
    expect(history[0].actionSucceeded).toBe(false);
    expect(history[0].prDiff).toBeUndefined();

    const summary = agentMetrics.computeMetrics();
    expect(summary.healing.totalHealingAttempts).toBe(1);
    expect(summary.healing.failedHeals).toBe(1);
    expect(summary.healing.verifiedActions).toBe(0);
    expect(summary.prDiffsCount).toBe(0);
  });

  test('SH-004 | Fails when several elements match ambiguously', async ({
    page,
    healingPage,
    agentMetrics,
  }) => {
    await page.setContent(`<!DOCTYPE html>
      <html>
        <body>
          <main>
            <div id="clicked">none</div>
            <div class="bus-card">
              <span>Operator A</span>
              <button onclick="document.getElementById('clicked').textContent='A'">View Seats</button>
            </div>
            <div class="bus-card">
              <span>Operator B</span>
              <button onclick="document.getElementById('clicked').textContent='B'">View Seats</button>
            </div>
          </main>
        </body>
      </html>`);

    // 1. Accessibility-level ambiguity: both "View Seats" buttons tie in the ARIA snapshot
    await expect(
      healingPage.click('.stale-view-seats-btn', {
        intent: 'Click View Seats button',
        timeoutMs: 500,
      }),
    ).rejects.toThrow(/Ambiguous match|could not recover/i);

    await expect(page.locator('#clicked')).toHaveText('none');
    const history = healingPage.getHealingHistory();
    expect(history).toHaveLength(1);
    expect(history[0].healed).toBe(false);
    expect(history[0].actionSucceeded).toBe(false);
    expect(history[0].prDiff).toBeUndefined();
    expect(agentMetrics.computeMetrics().healing.failedHeals).toBe(1);

    // 2. DOM-level uniqueness guard: even if an LLM returns one ref, SelfHealingGraph rejects matchCount > 1
    class SingleRefStubModel extends BaseChatModel {
      _llmType() {
        return 'stub';
      }
      async _generate(messages: any[]) {
        const promptText = messages.map((m) => String(m.content)).join('\n');
        const refMatch = promptText.match(/button "View Seats" \[ref=(e\d+)\]/);
        const pickedRef = refMatch ? refMatch[1] : 'e4';
        return {
          generations: [
            {
              text: '',
              message: new AIMessage(
                JSON.stringify({
                  targetRef: pickedRef,
                  role: 'button',
                  accessibleName: 'View Seats',
                  suggestedPlaywrightCode: "page.getByRole('button', { name: 'View Seats' })",
                  confidence: 0.95,
                  rationale: 'Stubbed single ref to verify DOM uniqueness guard',
                }),
              ),
            },
          ],
        };
      }
    }

    const graph = new SelfHealingGraph({
      llm: { provider: 'local-heuristic', modelName: 'stub', model: new SingleRefStubModel({}) },
    });
    const domGuardResult = await graph.heal(page, {
      brokenSelector: '.stale-view-seats-btn',
      action: 'click',
      intent: 'Click View Seats button',
      errorMessage: 'Timeout',
    });

    expect(domGuardResult.healed).toBe(false);
    expect(domGuardResult.verifiedUniqueMatch).toBe(false);
    expect(domGuardResult.actionSucceeded).toBe(false);
    expect(domGuardResult.error).toMatch(/Ambiguous match: 2 DOM elements match/i);
    await expect(page.locator('#clicked')).toHaveText('none');
  });
});
