// =============================================================================
// playwright.config.ts — Enterprise Execution & Scaling Configuration
// Implements: Sharding → Parallelism → Dynamic Workers → Report Merging → Retry Strategy → Session Reuse (storageState)
// =============================================================================

import { defineConfig, devices } from '@playwright/test';
import * as os from 'os';
import * as path from 'path';
import dotenv from 'dotenv';

// ── 0. Environment Variable Loading ──────────────────────────────────────────
dotenv.config({ path: path.resolve(__dirname, '.env') });

const isCI = !!process.env.CI;
const cpuCount = os.cpus().length;
const authFile = path.resolve(__dirname, 'auth/auth.json');

export default defineConfig({
  // ── 1. Global Setup & Test Discovery ─────────────────────────────────────────
  globalSetup: require.resolve('./tests/utils/GlobalSetup.ts'),
  testDir: path.resolve(__dirname, './tests/specs'),
  testMatch: ['**/*.spec.ts'],

  // ── 2. Parallelism ──────────────────────────────────────────────────────────
  fullyParallel: true,

  // ── 3. Dynamic Workers (Resource Management) ────────────────────────────────
  workers: isCI 
    ? Math.max(2, Math.floor(cpuCount / 2)) 
    : '50%',

  // ── 4. Retry Strategy ───────────────────────────────────────────────────────
  retries: isCI ? 2 : 0,
  forbidOnly: isCI,

  // ── 5. Timeouts & Resource Controls ─────────────────────────────────────────
  timeout: 90_000,               // 90s per test execution
  expect: { timeout: 10_000 },   // 10s per assertion

  // ── 6. Report Merging & Multi-Reporter Setup ────────────────────────────────
  reporter: isCI
    ? [
        ['blob', { outputDir: path.resolve(__dirname, 'blob-report') }],
        ['json', { outputFile: path.resolve(__dirname, 'test-results/results.json') }],
        ['github'],
      ]
    : [
        ['list'],
        ['html', { outputFolder: path.resolve(__dirname, 'playwright-report'), open: 'never' }],
        ['json', { outputFile: path.resolve(__dirname, 'test-results/results.json') }],
      ],

  // ── 7. Shared Execution & Resource Management ──────────────────────────────
  use: {
    baseURL: process.env.BASE_URL || 'https://www.redbus.in',
    headless: true,
    viewport: { width: 1280, height: 720 },
    ignoreHTTPSErrors: true,
    
    // Resource Management & Debugging Artifacts
    screenshot: 'only-on-failure',
    video: 'on-first-retry',
    trace: 'retain-on-failure',

    // Timeouts
    actionTimeout: 15_000,
    navigationTimeout: 30_000,

    // Browser Flags for Memory & Resource Efficiency
    launchOptions: {
      args: [
        '--disable-blink-features=AutomationControlled',
        '--disable-dev-shm-usage', // Overcome limited shared memory space in Docker/CI
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-gpu',
      ],
    },

    extraHTTPHeaders: {
      'Accept-Language': 'en-US,en;q=0.9',
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
        'AppleWebKit/537.36 (KHTML, like Gecko) ' +
        'Chrome/124.0.0.0 Safari/537.36',
    },
  },

  // ── Output Directory ───────────────────────────────────────────────────────
  outputDir: path.resolve(__dirname, 'test-results/'),

  // ── Projects (Cross-Browser Matrix & Setup Dependency) ──────────────────────
  projects: [
    {
      name: 'setup',
      testMatch: /.*\.setup\.ts/,
      use: {
        storageState: undefined,
      },
    },
    {
      name: 'chromium',
      dependencies: ['setup'],
      use: {
        ...devices['Desktop Chrome'],
        storageState: authFile,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
    },
    {
      name: 'firefox',
      dependencies: ['setup'],
      use: {
        ...devices['Desktop Firefox'],
        storageState: authFile,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:124.0) Gecko/20100101 Firefox/124.0',
      },
    },
    {
      name: 'webkit',
      dependencies: ['setup'],
      use: {
        ...devices['Desktop Safari'],
        storageState: authFile,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
      },
    },
    {
      name: 'mobile-chrome',
      dependencies: ['setup'],
      use: {
        ...devices['Pixel 5'],
        storageState: undefined,
      },
      testMatch: ['**/mobile.spec.ts'],
    },
  ],
});
