/**
 * Phase 9–11 E2E (BUILD_PLAN acceptance).
 * Runs against the LOCAL dev backend (local Postgres, Phase 3
 * migrations reset by global-setup). Self-contained helpers, copied
 * from the phase4-5/phase6-8 pattern — those specs are untouched.
 *
 * Journeys (ARCHITECTURE §15.3):
 *   7.  Add receipt, scan it, edit suggestions and confirm.
 *   13. Attempt to access a different household's record.
 *   14. Installable PWA shell and offline messaging.
 *   + Phase 10 realtime: a change on one device appears on another
 *     without a manual refresh (version polling).
 *   + Phase 10 performance: Home + Expenses load fast with a
 *     200-expense household (scripts/seed-performance.mjs).
 *   + Phase 10 accessibility: every button has an accessible name,
 *     dialogs are labelled, keyboard focus lands on real controls.
 */
import { execSync } from "node:child_process";
import path from "node:path";
import { test, expect, type BrowserContext, type Page } from "@playwright/test";

const uid = () => Math.random().toString(36).slice(2, 10);
const RECEIPT_FIXTURE = path.join(__dirname, "..", "fixtures", "receipt-sample.png");

async function signup(page: Page, name: string): Promise<string> {
  const email = `${name.toLowerCase()}-${uid()}@example.com`;
  await page.goto("/signup");
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("password123");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/onboarding/);
  return email;
}

async function login(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("password123");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/home/);
}

async function createHousehold(page: Page, name: string): Promise<string> {
  await page.goto("/onboarding");
  await page.getByLabel("Household name").fill(name);
  await page.getByRole("button", { name: "Create new household" }).click();
  await expect(page).toHaveURL(/\/onboarding\/created/);
  const code = (await page.locator("main p.text-4xl").textContent())?.trim() ?? "";
  expect(code).toMatch(/^[A-Z2-9]{8}$/);
  await page.getByRole("link", { name: /Go to Household Dashboard/ }).click();
  await expect(page).toHaveURL(/\/home/);
  return code;
}

async function joinHousehold(page: Page, code: string): Promise<void> {
  await page.goto("/onboarding");
  await page.getByLabel("Household code").fill(code);
  await page.getByRole("button", { name: "Join household" }).click();
  await expect(page).toHaveURL(/\/home/);
}

async function addExpense(page: Page, amount: string, description: string): Promise<void> {
  await page.getByRole("button", { name: "Add expense" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("Total amount").fill(amount);
  await page.getByLabel("What’s this for?").fill(description);
  await page.getByRole("button", { name: "Groceries", exact: true }).click();
  await page.getByRole("button", { name: "Save expense" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("receipt scan prefills the form and the confirmed expense keeps the receipt", async ({
  browser,
}) => {
  const ctx: BrowserContext = await browser.newContext();
  const page = await ctx.newPage();
  await signup(page, "Aarav");
  await createHousehold(page, "Flat 9-11");

  await page.getByRole("button", { name: "Add expense" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  // The fixture receipt reads: BIG BAZAAR, TOTAL Rs. 1234.50, 01/12/2026.
  await page.setInputFiles('[data-testid="scan-receipt-input"]', RECEIPT_FIXTURE);
  // 60s: on a cold dev server the first server-action call compiles
  // before Tesseract even starts, so 30s is tight on this small VM.
  await expect(page.getByText("Suggestions filled in — check them before saving.")).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByLabel("Total amount")).toHaveValue("1234.50");
  await expect(page.getByLabel("Merchant")).toHaveValue("BIG BAZAAR");
  await expect(page.getByLabel("Date")).toHaveValue("2026-12-01");
  await expect(page.getByRole("button", { name: "Groceries", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // Suggestions are editable: correct the description before saving.
  await page.getByLabel("What’s this for?").fill("BIG BAZAAR weekly shop");
  // The receipt is dated 01/12/2026 but this member joined today, so
  // an expense dated before the join date is rejected — move the date
  // to today (also proves the suggested date is editable).
  const todayIst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  await page.getByLabel("Date").fill(todayIst);
  await page.getByRole("button", { name: "Save expense" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.goto("/expenses");
  await expect(page.getByText("BIG BAZAAR weekly shop")).toBeVisible();
  await page.getByRole("link", { name: /BIG BAZAAR weekly shop/ }).first().click();
  await expect(page).toHaveURL(/\/expenses\//);
  await expect(page.getByText("Receipts & notes (1)")).toBeVisible();
  await expect(page.getByText("receipt-sample.png")).toBeVisible();
  await ctx.close();
});

test("a change on one device appears on another without a manual refresh", async ({
  browser,
}) => {
  const aCtx: BrowserContext = await browser.newContext();
  const bCtx: BrowserContext = await browser.newContext();
  const a = await aCtx.newPage();
  const b = await bCtx.newPage();
  await signup(a, "Aarav");
  const code = await createHousehold(a, "Flat Poll");
  await signup(b, "Meera");
  await joinHousehold(b, code);

  await b.goto("/expenses");
  await expect(b.getByText("No expenses match these filters")).toBeVisible();
  await addExpense(a, "500.00", "Poll check expense");
  // B never refreshes: the version poller must surface the new row.
  await expect(b.getByText("Poll check expense")).toBeVisible({ timeout: 45_000 });
  await aCtx.close();
  await bCtx.close();
});

test("a member of another household cannot open the expense", async ({ browser }) => {
  const aCtx: BrowserContext = await browser.newContext();
  const bCtx: BrowserContext = await browser.newContext();
  const a = await aCtx.newPage();
  const b = await bCtx.newPage();
  await signup(a, "Aarav");
  await createHousehold(a, "Flat Secret");
  await addExpense(a, "250.00", "Secret expense");
  await a.goto("/expenses");
  await a.getByRole("link", { name: /Secret expense/ }).first().click();
  await expect(a).toHaveURL(/\/expenses\//);
  const expenseUrl = a.url();

  await signup(b, "Kabir");
  await createHousehold(b, "Flat Other");
  await b.goto(expenseUrl);
  await expect(b.getByText("This page could not be found.")).toBeVisible();
  await aCtx.close();
  await bCtx.close();
});

test("PWA shell: manifest, service worker, offline message and banner", async ({
  browser,
}) => {
  const ctx: BrowserContext = await browser.newContext();
  const page = await ctx.newPage();
  await signup(page, "Aarav");
  await createHousehold(page, "Flat PWA");

  const manifest = await page.request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBeTruthy();
  const manifestJson = (await manifest.json()) as { name: string; display: string };
  expect(manifestJson.name).toBe("Flatmate Expenses");
  expect(manifestJson.display).toBe("standalone");
  const icon = await page.request.get("/icons/icon-192.png");
  expect(icon.ok()).toBeTruthy();
  const sw = await page.request.get("/sw.js");
  expect(sw.ok()).toBeTruthy();
  expect(await sw.text()).toContain("Reconnect to view household data");

  // Wait for the worker to take control, then go offline.
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, {
    timeout: 15_000,
  });
  await ctx.setOffline(true);
  await expect(page.getByRole("status").first()).toContainText("You’re offline", { timeout: 10_000 });
  await page.goto("/home");
  await expect(page.getByText("Reconnect to view household data")).toBeVisible();
  await ctx.setOffline(false);
  await page.reload();
  await expect(page.getByRole("status")).toHaveCount(0);
  // (The scan-sheet status elements are not on this page; only the banner uses role=status here.)
  await expect(page.getByRole("heading", { name: "Flat PWA" })).toBeVisible();
  await ctx.close();
});

test("200-expense household loads fast and stays zero-sum", async ({ browser }) => {
  const seedOut = execSync("node scripts/seed-performance.mjs", {
    cwd: process.cwd(),
    encoding: "utf-8",
    env: {
      ...process.env,
      DATABASE_URL:
        process.env.LOCAL_DEV_DATABASE_URL ??
        "postgres://postgres:flatmate_test@localhost:5432/flatmate_expenses_test",
    },
  });
  const perfEmail = /Login: (\S+) \/ password123/.exec(seedOut)?.[1];
  expect(perfEmail).toBeTruthy();
  const ctx: BrowserContext = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, perfEmail as string);

  const t0 = Date.now();
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: /Perf Flat/ })).toBeVisible();
  const homeMs = Date.now() - t0;
  const t1 = Date.now();
  await page.goto("/expenses");
  await expect(page.getByText("Seeded expense 200")).toBeVisible();
  const expensesMs = Date.now() - t1;
  console.log(`perf: /home ${homeMs}ms, /expenses ${expensesMs}ms (200 expenses)`);
  expect(homeMs).toBeLessThan(5000);
  expect(expensesMs).toBeLessThan(5000);
  await ctx.close();
});

test("accessibility: buttons have names, dialogs are labelled, keyboard reaches controls", async ({
  browser,
}) => {
  const ctx: BrowserContext = await browser.newContext();
  const page = await ctx.newPage();
  await signup(page, "Aarav");
  await createHousehold(page, "Flat A11y");

  const unnamed = await page.evaluate(() => {
    const bad: string[] = [];
    for (const b of document.querySelectorAll("button")) {
      const name = (b.textContent ?? "").trim() || b.getAttribute("aria-label") || "";
      if (!name) bad.push(b.outerHTML.slice(0, 120));
    }
    return bad;
  });
  expect(unnamed).toEqual([]);

  // Keyboard-only: Tab moves focus onto a real control. (The first
  // Tab can land on the Next.js dev portal element, so keep going.)
  let activeTag = "";
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("Tab");
    activeTag = await page.evaluate(() => document.activeElement?.tagName ?? "");
    if (["A", "BUTTON", "INPUT", "SELECT"].includes(activeTag)) break;
  }
  expect(["A", "BUTTON", "INPUT", "SELECT"]).toContain(activeTag);

  await page.getByRole("button", { name: "Add expense" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAccessibleName(/Add expense/);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await ctx.close();
});
