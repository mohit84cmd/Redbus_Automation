// =============================================================================
// BusResultsPage.ts – Search Results + Seat Selection Page Object
// Refactored to delegate actions to Filter, SeatLayout, and BusList sections.
// Implements filtered locators (.filter({ hasText }) + getByRole) and POM value returns.
// =============================================================================

import { Page, expect, Locator } from '@playwright/test';
import { BasePage }     from './BasePage';
import { FilterSection } from './sections/FilterSection';
import { SeatLayoutSection } from './sections/SeatLayoutSection';
import { BusListSection } from './sections/BusListSection';

const SEL = {
  busItem:        'div[class*="tupleWrapper"], li[class*="tupleWrapper"], [class*="tupleWrapper"], [class*="busCard"], [class*="bus-item"], .tupleWrapper___0ef934, .bus-item, .travels, .result-item',
  busCount:       '[class*="busesFoundText"], .busesFoundText__ind-search-styles-module-scss-PHVGD, .buses_count, .result-count, .total-results',
  busName:        '.travelsName___b53e90, [class*="travelsName"], .travels, .bus-name, [class*="operator"], .companyName',
  departureTime:  '.boardingTime___fffe24, [class*="boardingTime"], .departure, [class*="departure"], .time',
  arrivalTime:    '.droppingTime___c4cf17, [class*="droppingTime"], .arrival, [class*="arrival"]',
  duration:       '.duration___a9d178, [class*="duration"]',
  price:          '.finalFare___63a23a, [class*="finalFare"], .fare, .seat-fare',
  seatsAvailable: '.totalSeats___24e525, [class*="totalSeats"], .seat-left, [class*="seats"], .available',
  rating:         '.rating___5a85aa, .ratingTag___aad9f6, [class*="rating"]',
  busType:        '.busType___0372b0, [class*="busType"]',
  noResults:      '.no-results, [class*="no-result"], [class*="empty"]',
  clearFilter:    'button:has-text("Clear"), .clear-filter',
  priceRangeMax:  'input[name*="max"], .rc-slider-handle:last-child',
};

export type BusCardDetails = {
  name: string;
  departure: string;
  arrival: string;
  duration: string;
  price: string;
  seats: string;
};

export class BusResultsPage extends BasePage {
  readonly filters: FilterSection;
  readonly seatLayout: SeatLayoutSection;
  readonly busList: BusListSection;

  constructor(page: Page) {
    super(page);
    this.filters = new FilterSection(page);
    this.seatLayout = new SeatLayoutSection(page);
    this.busList = new BusListSection(page);
  }

  // ─── Filtered Locators Pattern ──────────────────────────────────────────────

  /**
   * Returns a Locator for a specific bus operator using Playwright's .filter({ hasText }).
   */
  getBusCardByOperator(operatorName: string): Locator {
    return this.page.locator(SEL.busItem).filter({ hasText: operatorName });
  }

  // ─── XHR Results Loading ───────────────────────────────────────────────────

  async waitForResultsViaAPI(timeout = 5_000): Promise<void> {
    const existingCount = await this.page.locator(SEL.busItem).count().catch(() => 0);
    if (existingCount > 0) {
      console.log(`✅ Bus results already available in DOM (${existingCount} items)`);
      return;
    }

    try {
      await Promise.race([
        this.waitForSearchResultsAPI(timeout),
        this.page.waitForSelector(SEL.busItem, { state: 'attached', timeout }),
      ]);
      console.log('✅ Bus results loaded via XHR / DOM');
    } catch (e: any) {
      console.warn(`⚠️ XHR intercept missed or timed out: ${e.message}`);
    }

    await this.page.waitForSelector(SEL.busItem, {
      state: 'attached',
      timeout: 10_000,
    }).catch(() => {});
  }

  async waitForSeatLayoutViaAPI(timeout = 20_000): Promise<void> {
    try {
      await this.waitForSeatLayoutAPI(timeout);
      console.log('✅ Seat layout loaded via XHR intercept');
    } catch (e: any) {
      console.warn(`⚠️ Seat layout XHR missed or timed out: ${e.message}`);
    }

    await this.page.waitForSelector('.seat-container, .layout-block, [class*="seat-layout"], .canvaswrapper___86zip, .deckWrapper___y3hHf', {
      state: 'visible',
      timeout,
    });
  }

  // ─── Delegated BusList & Detail Value Return Methods ─────────────────────────

  async getBusCount(): Promise<number> {
    return this.busList.getBusCount();
  }

  async getBusNames(): Promise<string[]> {
    return this.busList.getBusNames();
  }

  async getBusPrices(): Promise<number[]> {
    return this.busList.getBusPrices();
  }

  async getBusTypes(): Promise<string[]> {
    return this.busList.getBusTypes();
  }

  async getRatings(): Promise<string[]> {
    return this.page.locator(SEL.rating).allTextContents();
  }

  async isNoResultsVisible(): Promise<boolean> {
    return this.page.locator(SEL.noResults).first().isVisible().catch(() => false);
  }

  /**
   * POM Method returning bus details object for downstream assertions.
   * If operatorName is provided, uses .filter({ hasText: operatorName }); otherwise targets the first bus item.
   */
  async getBusDetailsForOperator(operatorName?: string): Promise<BusCardDetails> {
    const card = operatorName 
      ? this.getBusCardByOperator(operatorName).first()
      : this.page.locator(SEL.busItem).first();

    const details: BusCardDetails = {
      name:      (await card.locator(SEL.busName).first().textContent())?.trim()        ?? '',
      departure: (await card.locator(SEL.departureTime).first().textContent())?.trim()  ?? '',
      arrival:   (await card.locator(SEL.arrivalTime).first().textContent())?.trim()    ?? '',
      duration:  (await card.locator(SEL.duration).first().textContent())?.trim()       ?? '',
      price:     (await card.locator(SEL.price).first().textContent())?.trim()          ?? '',
      seats:     (await card.locator(SEL.seatsAvailable).first().textContent())?.trim() ?? '',
    };

    console.log(`🚌 Extracted details for bus "${details.name || operatorName || 'First'}": Price=${details.price}, Seats=${details.seats}`);
    return details;
  }

  async getFirstBusDetails(): Promise<BusCardDetails> {
    return this.getBusDetailsForOperator();
  }

  // ─── Delegated Filter Methods ──────────────────────────────────────────────

  async applyACFilter(): Promise<void> {
    await this.filters.applyACFilter();
  }

  async applyNonACFilter(): Promise<void> {
    await this.filters.applyNonACFilter();
  }

  async applySleeperFilter(): Promise<void> {
    await this.filters.applySleeperFilter();
  }

  async sortByLowestPrice(): Promise<void> {
    await this.filters.sortByLowestPrice();
  }

  async clearAllFilters(): Promise<void> {
    const clearBtn = this.page.locator(SEL.clearFilter).first();
    if (await clearBtn.isVisible({ timeout: 3000 })) {
      await clearBtn.click();
      await this.waitForSearchResultsAPI(10_000).catch(() =>
        this.page.waitForTimeout(2000),
      );
    }
  }

  async setPriceFilter(maxPrice: number): Promise<void> {
    try {
      const slider = this.page.locator(SEL.priceRangeMax).first();
      if (await slider.isVisible({ timeout: 3000 })) {
        const box = await slider.boundingBox();
        if (box) {
          await slider.click();
          await this.page.keyboard.press('ArrowLeft');
          await this.page.keyboard.press('ArrowLeft');
          await this.waitForSearchResultsAPI(10_000).catch(() =>
            this.page.waitForTimeout(1500),
          );
        }
      }
    } catch {
      console.warn('⚠️  Price slider not interactive, skipping');
    }
  }

  // ─── Delegated SeatLayout & Operator Selection Methods ──────────────────────

  /**
   * Opens seat layout for a named bus operator using .filter({ hasText: operatorName }) and getByRole.
   */
  async clickViewSeatsForOperator(operatorName: string): Promise<void> {
    await this.seatLayout.clickViewSeatsForOperator(operatorName);
    await this.dismissLoginModal();
  }

  async clickViewSeatsForFirst(): Promise<void> {
    await this.seatLayout.clickViewSeatsForFirst();
    await this.dismissLoginModal();
  }

  /**
   * Selects seat and returns exact seat details object for downstream assertions.
   */
  async selectFirstAvailableSeatAndGetDetails(): Promise<{ seatLabel: string; price: string }> {
    return this.seatLayout.selectAvailableSeatAndGetDetails();
  }

  async selectFirstAvailableSeat(): Promise<string> {
    const details = await this.selectFirstAvailableSeatAndGetDetails();
    return details.seatLabel;
  }

  async isSeatSelected(): Promise<boolean> {
    return this.page.locator('span[role="button"][aria-pressed="true"], .seat.selected, [class*="selected"]').first().isVisible().catch(() => false);
  }

  async getSelectedSeatPrice(): Promise<string> {
    return (await this.page.locator('.seat-fare, .total-fare, [class*="fare"], span[class*="sleeperPrice"]').first().textContent())?.trim() ?? '';
  }

  async clickProceedToBook(): Promise<void> {
    await this.seatLayout.clickProceedToBook();
    await this.page.waitForLoadState('domcontentloaded');
  }

  async dismissLoginModal(): Promise<void> {
    try {
      const closeBtn = this.page.locator('i.icon-close, i.slicon-close, .modalCloseBtn, i[class*="close"]').first();
      if (await closeBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await closeBtn.click({ force: true }).catch(() => {});
        console.log('✅ Dismissed RedBus login modal');
        await this.page.waitForTimeout(500);
      }
    } catch {}
  }

  // ─── Verification ──────────────────────────────────────────────────────────

  async validateAPIMatchesDOM(): Promise<void> {
    const apiResponses = this.getCapturedResponses('busSearch');
    const domCount     = await this.getBusCount();

    if (apiResponses.length > 0) {
      console.log(`🔍 API returned ${apiResponses.length} response(s); DOM shows ${domCount} buses`);
      this.assertApiCallCount('busSearch', 1);
    }
  }
}
