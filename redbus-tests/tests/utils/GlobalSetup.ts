import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { chromium, FullConfig } from '@playwright/test';

// Load .env environment variables
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

export default async function globalSetup(config: FullConfig) {
  const authDir = path.resolve(__dirname, '../../auth');
  if (!fs.existsSync(authDir)) {
    fs.mkdirSync(authDir, { recursive: true });
  }

  const authFile = path.join(authDir, 'auth.json');
  console.log(`🔑 GlobalSetup: Initializing authentication session state -> ${authFile}`);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    baseURL: process.env.BASE_URL || 'https://www.redbus.in',
  });
  const page = await context.newPage();

  try {
    // Inject mock session cookies to replicate logged-in session state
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

    await context.storageState({ path: authFile });
    console.log('✅ GlobalSetup: Authentication state successfully saved to auth/auth.json');
  } catch (err: any) {
    console.warn(`⚠️ GlobalSetup warning: ${err.message}. Creating fallback storageState.`);
    const fallbackState = {
      cookies: [
        {
          name: 'logged_in',
          value: 'true',
          domain: '.redbus.in',
          path: '/',
          expires: -1,
          httpOnly: false,
          secure: false,
          sameSite: 'Lax',
        },
      ],
      origins: [],
    };
    fs.writeFileSync(authFile, JSON.stringify(fallbackState, null, 2));
  } finally {
    await browser.close();
  }
}
