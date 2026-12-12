// =============================================================================
// FROZEN DETERMINISTIC PLAYWRIGHT TEST (Generate-Then-Freeze Pattern)
// Story ID : story-redbus-search
// Title    : RedBus Bus Search Flow
// Generated: 2026-12-12T08:58:45.096Z
// Zero LLM calls at runtime — fast, predictable, inexpensive CI execution.
// =============================================================================

import { test, expect } from '@playwright/test';
import { MockApiManager } from '../../utils/MockApiManager';

test.describe('RedBus Bus Search Flow @smoke @frozen', () => {
  test.use({ storageState: undefined });

  test('story-redbus-search | RedBus Bus Search Flow', async ({ page }) => {
    await MockApiManager.injectFullMockSuite(page);
    // Step 1: Navigate to https://www.redbus.in
    await page.goto('https://www.redbus.in', { waitUntil: 'domcontentloaded' });
    // Step 2: [step-1] Fill Source City
    await page.getByRole('combobox', { name: 'Source City' }).first().fill('Mumbai');
    // Step 3: [step-2] Fill Destination City
    await page.getByRole('combobox', { name: 'Destination City' }).first().fill('Pune');
    // Step 4: [step-3] Click Search Buses
    await page.getByRole('button', { name: 'Search Buses' }).first().click();
    // Step 5: [step-4] Verify URL contains "bus-tickets"
    await expect(page).toHaveURL(/bus-tickets/i);
    // Step 6: [step-5] Verify View Seats
    await expect(page.getByRole('button', { name: 'View Seats' }).first()).toContainText('View Seats');
  });
});
