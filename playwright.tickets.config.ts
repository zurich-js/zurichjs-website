import { defineConfig } from '@playwright/test';
import base from './playwright.config';
import { SITE_PORT } from './e2e/tickets/seeds.ts';

/**
 * Getting, buying and cancelling tickets, against the site's real server function and a fake Sane
 * (docs/systems/testing.md). It makes its own build, next to the one the other suite checks: `pnpm e2e:tickets`.
 */
export default defineConfig(base, {
  testDir: './e2e/tickets',
  testIgnore: [],
  use: { baseURL: `http://localhost:${SITE_PORT}` },
  webServer: {
    command: 'tsx e2e/tickets/serve.ts',
    url: `http://localhost:${SITE_PORT}`,
    timeout: 240_000,
    reuseExistingServer: !process.env.CI,
  },
});
