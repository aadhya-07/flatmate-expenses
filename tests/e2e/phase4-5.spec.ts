/**
 * Phase 4–5 smoke test (BUILD_PLAN acceptance).
 * Runs against the LOCAL dev backend (local Postgres, Phase 3
 * migrations reset by global-setup). Hand-calculated balances:
 *
 *   E1 ₹900 equal-all, paid by Aarav  → Aarav +600, Meera −300, Rohan −300
 *   E2 ₹1,000 custom 400/300/300, paid by Aarav
 *       → Aarav +1,200, Meera −600, Rohan −600
 *   E3 ₹1,000 percentages 50/30/20, paid by Meera
 *       → Aarav +700, Meera +100, Rohan −800   (sums to ₹0)
 *       (shares 500/300/200; Aarav paid 1,900 − shares 1,200 = +700,
 *       Meera paid 1,000 − shares 900 = +100)
 */
import { test, expect, type BrowserContext, type Page } from "@playwright/test";

const uid = () => Math.random().toString(36).slice(2, 10);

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

async function addExpense(
  page: Page,
  opts: {
    amount: string;
    description: string;
    method: "Equal" | "Custom" | "Percent";
    paidBy?: string;
    shares?: Record<string, string>;
  },
): Promise<void> {
  await page.getByRole("button", { name: "Add expense" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("Total amount").fill(opts.amount);
  await page.getByLabel("What’s this for?").fill(opts.description);
  await page.getByRole("button", { name: "Groceries", exact: true }).click();
  if (opts.paidBy) {
    // Playwright selectOption({ label }) is an EXACT match, and the
    // sheet labels the current user's option "Name (you)" — so a bare
    // "Meera" never matches and the select waits out the whole test
    // timeout (this hung E3). Resolve the option by name instead.
    const select = page.getByLabel("Paid by");
    const value = await select
      .locator("option", { hasText: opts.paidBy })
      .first()
      .getAttribute("value");
    await select.selectOption({ value: value ?? "" });
  }
  if (opts.method !== "Equal") {
    await page.getByRole("button", { name: opts.method, exact: true }).click();
    const labelPrefix = opts.method === "Custom" ? "Custom share for " : "Percentage share for ";
    for (const [name, value] of Object.entries(opts.shares ?? {})) {
      await page.getByLabel(`${labelPrefix}${name}`).fill(value);
    }
  }
  await page.getByRole("button", { name: "Save expense" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("signup → household → joins → expenses reconcile to the paise", async ({
  browser,
}) => {
  const aaravCtx: BrowserContext = await browser.newContext();
  const meeraCtx: BrowserContext = await browser.newContext();
  const rohanCtx: BrowserContext = await browser.newContext();
  const aarav = await aaravCtx.newPage();
  const meera = await meeraCtx.newPage();
  const rohan = await rohanCtx.newPage();

  try {
    // Aarav signs up and creates the household.
    await signup(aarav, "Aarav");
    await expect(aarav.getByRole("heading", { name: /Welcome, Aarav/ })).toBeVisible();
    const code = await createHousehold(aarav, "Flat 4B");
    await expect(aarav.getByRole("heading", { name: "Flat 4B" })).toBeVisible();
    await expect(aarav.getByText("You are settled overall")).toBeVisible();

    // Meera and Rohan sign up and join with the code.
    await signup(meera, "Meera");
    await joinHousehold(meera, code);
    await expect(meera.getByRole("heading", { name: "Flat 4B" })).toBeVisible();
    await signup(rohan, "Rohan");
    await joinHousehold(rohan, code);
    await expect(rohan.getByRole("heading", { name: "Flat 4B" })).toBeVisible();

    // A bad code shows the single generic error (PRD §5.3).
    const strangerCtx = await browser.newContext();
    const stranger = await strangerCtx.newPage();
    await signup(stranger, "Kabir");
    await stranger.getByLabel("Household code").fill("BADCODE1");
    await stranger.getByRole("button", { name: "Join household" }).click();
    await expect(stranger.getByText("That code didn't work")).toBeVisible();
    await strangerCtx.close();

    // E1: ₹900 equal-all, paid by Aarav → Aarav +600.
    await addExpense(aarav, { amount: "900.00", description: "Weekly groceries", method: "Equal" });
    await aarav.goto("/expenses");
    await expect(aarav.getByText("Weekly groceries")).toBeVisible();
    await aarav.goto("/home");
    await expect(aarav.getByText("You are owed ₹600.00 overall")).toBeVisible();
    await expect(aarav.getByText("is owed ₹600.00")).toBeVisible();
    await meera.goto("/home");
    await expect(meera.getByText("You owe ₹300.00 overall")).toBeVisible();

    // E2: ₹1,000 custom 400/300/300, paid by Aarav → Aarav +1,200.
    await addExpense(aarav, {
      amount: "1000.00",
      description: "Dinner takeaway",
      method: "Custom",
      shares: { Aarav: "400.00", Meera: "300.00", Rohan: "300.00" },
    });
    await aarav.goto("/home");
    await expect(aarav.getByText("You are owed ₹1,200.00 overall")).toBeVisible();
    await meera.goto("/home");
    await expect(meera.getByText("You owe ₹600.00 overall")).toBeVisible();

    // E3: ₹1,000 percentages 50/30/20, paid by Meera
    //     → Aarav +700, Meera +100, Rohan −800.
    await addExpense(meera, {
      amount: "1000.00",
      description: "Utilities split",
      method: "Percent",
      paidBy: "Meera",
      shares: { Aarav: "50", Meera: "30", Rohan: "20" },
    });
    await meera.goto("/home");
    await expect(meera.getByText("You are owed ₹100.00 overall")).toBeVisible();
    await aarav.goto("/home");
    await expect(aarav.getByText("You are owed ₹700.00 overall")).toBeVisible();
    await rohan.goto("/home");
    await expect(rohan.getByText("You owe ₹800.00 overall")).toBeVisible();

    // Soft delete with 6-second undo restores the expense.
    await aarav.goto("/expenses");
    await aarav
      .locator("li", { hasText: "Utilities split" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(aarav.getByText("Expense deleted")).toBeVisible();
    await aarav.getByRole("button", { name: "Undo" }).click();
    await expect(aarav.getByText("Utilities split")).toBeVisible();
  } finally {
    await aaravCtx.close();
    await meeraCtx.close();
    await rohanCtx.close();
  }
});
