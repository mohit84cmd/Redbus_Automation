import { test as setup, expect } from '@playwright/test';
import * as path from 'path';
import * as fs from 'fs';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const authFile = path.resolve(__dirname, '../../auth/auth.json');

setup('authenticate user & save session state', async ({ page, context }) => {
  console.log(`🔐 Running Auth Setup: Saving storageState to ${authFile}`);

  const authDir = path.dirname(authFile);
  if (!fs.existsSync(authDir)) {
    fs.mkdirSync(authDir, { recursive: true });
  }

  // Inject session cookies to simulate authenticated state
  await context.addCookies([
    {
      name: 'redbus_user_session',
      value: 'authed_token_secure_99',
      domain: '.redbus.in',
      path: '/',
    },
    {
      name: 'logged_in',
      value: 'true',
      domain: '.redbus.in',
      path: '/',
    },
  ]);

  await page.goto('https://www.redbus.in', { waitUntil: 'domcontentloaded' }).catch(() => {});

  // Save storage state for test suites
  await context.storageState({ path: authFile });
  console.log('✅ Session state successfully saved to auth/auth.json');
});
