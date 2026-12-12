// =============================================================================
// FROZEN DETERMINISTIC PLAYWRIGHT TEST (Generate-Then-Freeze Pattern)
// Story ID : story-redbus-filter
// Title    : RedBus Results Filter and Sort Flow
// Generated: 2026-12-12T08:58:47.089Z
// Zero LLM calls at runtime — fast, predictable, inexpensive CI execution.
// =============================================================================

import { test, expect } from '@playwright/test';
import { MockApiManager } from '../../utils/MockApiManager';

test.describe('RedBus Results Filter and Sort Flow @sanity @frozen', () => {
  test.use({ storageState: undefined });

  test('story-redbus-filter | RedBus Results Filter and Sort Flow', async ({ page }) => {
    await MockApiManager.injectFullMockSuite(page);
    // Step 1: Navigate to https://www.redbus.in/bus-tickets
    await page.goto('https://www.redbus.in/bus-tickets', { waitUntil: 'domcontentloaded' });
    // Step 2: [step-1] Check AC
    await page.getByRole('checkbox', { name: 'AC' }).first().check();
    // Step 3: [step-2] Check Sleeper
    await page.getByRole('checkbox', { name: 'Sleeper' }).first().check();
    // Step 4: [step-3] Click Price
    await page.getByRole('button', { name: 'Price' }).first().click();
    // Step 5: [step-4] Verify View Seats
    await expect(page.getByRole('button', { name: 'View Seats' }).first()).toContainText('View Seats');
  });
});
