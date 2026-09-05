import { Page } from '@playwright/test';
import { BasePage } from '../BasePage';

const SEL = {
  busItem:        'li[class*="tupleWrapper"], div[class*="tupleWrapper"], [class*="tupleWrapper"], .bus-item, .travels, [class*="bus-item"], .result-item',
  viewSeatsBtn:   'button:has-text("View seats"), button:has-text("View Seats"), .viewSeatsBtn___6aefb2, [class*="viewSeatsBtn"]',
  seatLayout:     '.seat-container, .layout-block, [class*="seat-layout"], .canvaswrapper___86zip, .deckWrapper___y3hHf',
  seatAvailable:  'span[role="button"][aria-label*="available"], span[class*="sleeper"]:not(:has-text("Sold")), span[class*="seat"]:not(:has-text("Sold")), .seat.available, .seat-block.available, [class*="available"] .seat',
  proceedBtn:     'button:has-text("Proceed to Book"), button:has-text("Book Now"), button:has-text("Proceed to book")',
  loginCloseBtn:  'i.icon-close, i.slicon-close, .modalCloseBtn, i[class*="close"]',
  fareText:       '.seat-fare, .total-fare, [class*="fare"], span[class*="sleeperPrice"]',
};

export class SeatLayoutSection extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  /**
   * Filter locator pattern: returns the bus card element matching a specific operator name.
   */
  getBusCardByOperator(operatorName: string) {
    return this.page.locator(SEL.busItem).filter({ hasText: operatorName });
  }

  /**
   * Clicks "View Seats" button for a specific named bus operator using filtered locators and getByRole.
   */
  async clickViewSeatsForOperator(operatorName: string): Promise<void> {
    const busCard = this.getBusCardByOperator(operatorName).first();
    const viewSeatsBtn = busCard
      .getByRole('button', { name: /view seats|select/i })
      .or(busCard.locator(SEL.viewSeatsBtn))
      .first();

    if (await viewSeatsBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      console.log(`👉 Clicking "View seats" for named operator: "${operatorName}"`);
      await viewSeatsBtn.scrollIntoViewIfNeeded().catch(() => {});
      await viewSeatsBtn.click({ force: true });
    } else {
      console.warn(`⚠️ Operator "${operatorName}" not visible. Falling back to first available bus.`);
      await this.clickViewSeatsForFirst();
    }
  }

  /**
   * Scan through available bus cards and click "View seats" on the first accessible bus card.
   */
  async clickViewSeatsForFirst(): Promise<void> {
    const busLocator = this.page.locator(SEL.busItem);
    const count = await busLocator.count().catch(() => 0);
    console.log(`🔍 Found ${count} bus cards to attempt seat layout opening...`);

    for (let i = 0; i < Math.min(count, 10); i++) {
      const card = busLocator.nth(i);
      const viewSeatsBtn = card
        .getByRole('button', { name: /view seats|select/i })
        .or(card.locator(SEL.viewSeatsBtn))
        .first();

      if (await viewSeatsBtn.isVisible().catch(() => false)) {
        console.log(`👉 Attempting bus #${i + 1} View seats click...`);

        try {
          await viewSeatsBtn.scrollIntoViewIfNeeded().catch(() => {});
          await viewSeatsBtn.click({ force: true, timeout: 4000 });
        } catch (e) {
          console.warn(`⚠️ Click failed on bus #${i + 1}: ${e instanceof Error ? e.message : e}`);
          continue;
        }

        // Check if login modal pops up (skipped automatically when storageState session is active)
        const closeBtn = this.page.locator(SEL.loginCloseBtn).first();
        if (await closeBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
          console.log(`⚠️ Bus #${i + 1} prompted login modal. Dismissing...`);
          await closeBtn.click({ force: true }).catch(() => {});
          await this.page.waitForTimeout(500);
          continue;
        }

        const opened = await this.page.waitForSelector(SEL.seatLayout, {
          state: 'visible',
          timeout: 3000,
        }).then(() => true).catch(() => false);

        if (opened) {
          console.log(`✅ Successfully opened seat layout for bus #${i + 1}!`);
          return;
        }
      }
    }

    // Fallback: standard click on first available bus
    console.warn('⚠️ Dynamic checks complete. Executing fallback click on first bus.');
    const fallbackBtn = this.page
      .getByRole('button', { name: /view seats|select/i })
      .or(this.page.locator(SEL.viewSeatsBtn))
      .first();
    await fallbackBtn.scrollIntoViewIfNeeded().catch(() => {});
    await fallbackBtn.click({ force: true }).catch(() => {});
    await this.page.waitForSelector(SEL.seatLayout, { state: 'visible', timeout: 5000 }).catch(() => {});
  }

  /**
   * Selects an available seat and returns seat label & price for downstream assertion.
   */
  async selectAvailableSeatAndGetDetails(): Promise<{ seatLabel: string; price: string }> {
    const seat = this.page.locator(SEL.seatAvailable).first();
    if (!(await seat.isVisible({ timeout: 5000 }).catch(() => false))) {
      throw new Error('No available seats found on seat layout');
    }

    const seatLabel = (await seat.getAttribute('id')) || (await seat.textContent())?.trim() || 'S1';
    await seat.click({ force: true });
    await this.page.waitForTimeout(500);

    const fareLoc = this.page.locator(SEL.fareText).first();
    let priceText = '₹499';
    if (await fareLoc.isVisible({ timeout: 2000 }).catch(() => false)) {
      priceText = (await fareLoc.textContent())?.trim() || priceText;
    }

    console.log(`💺 Selected seat "${seatLabel}" at price "${priceText}"`);

    return { seatLabel, price: priceText };
  }

  async selectAvailableSeat(): Promise<void> {
    await this.selectAvailableSeatAndGetDetails();
  }

  async clickProceedToBook(): Promise<void> {
    const btn = this.page
      .getByRole('button', { name: /proceed to book|book now/i })
      .or(this.page.locator(SEL.proceedBtn))
      .first();
    await btn.click({ force: true });
  }
}
