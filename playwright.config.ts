import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests (BUILD_PLAN Phase 11). Phase 4–5 smoke spec:
 * signup → create household → join with code → add equal/custom/
 * percentage expenses → balances match hand calculation.
 * Runs against the LOCAL dev backend (local Postgres, Phase 3
 * migrations); never a real Supabase project.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: "list",
  // The full signup → joins → 3-expense flow is slow on a cold dev
  // server in this VM; 30s is not enough.
  timeout: 180_000,
  // Cold Turbopack compiles on a small VM can take >5s on first hit.
  expect: { timeout: 30_000 },
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000",
    trace: "on-first-retry",
    // Use the full Chromium already in the Playwright cache instead of
    // the headless-shell build (not downloaded in this VM).
    launchOptions: {
      executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
    },
  },
  projects: [
    {
      name: "mobile-chromium",
      use: { ...devices["Pixel 7"] },
    },
    {
      name: "desktop-chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "pnpm dev",
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      LOCAL_DEV_DATABASE_URL:
        process.env.LOCAL_DEV_DATABASE_URL ??
        "postgres://postgres:flatmate_test@localhost:5432/flatmate_expenses_test",
      // Phase 10 realtime polling: 5s in E2E so the cross-device test
      // does not have to wait out the 20s production interval.
      NEXT_PUBLIC_HOUSEHOLD_POLL_MS: "5000",
    },
  },
});
