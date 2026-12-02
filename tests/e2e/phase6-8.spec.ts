/**
 * Phase 6–8 E2E (BUILD_PLAN acceptance).
 * Runs against the LOCAL dev backend (local Postgres, Phase 3
 * migrations reset by global-setup). Self-contained helpers, copied
 * from the phase4-5 pattern — phase4-5.spec.ts is untouched.
 *
 * Scenario (fresh household, 3 members):
 *   E1 ₹900 equal-all, paid by Aarav → Aarav +600, Meera −300, Rohan −300
 *   S1 partial settlement Meera → Aarav ₹100 (suggested ₹300)
 *       → Aarav +500, Meera −200, Rohan −300
 *   S2 oversized settlement Rohan → Aarav ₹400 (suggested ₹300),
 *       two-step confirm → Aarav +100, Meera −200, Rohan +100
 *   R1 recurring Wi-Fi ₹999 equal-all, draft confirmed once as Aarav
 *       → Aarav +766, Meera −533, Rohan −233  (shares 333 each)
 *   CSV exports recomputed from expenses + shares + settlements must
 *       reproduce those exact in-app balances.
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

async function addExpense(page: Page, amount: string, description: string): Promise<void> {
  await page.getByRole("button", { name: "Add expense" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("Total amount").fill(amount);
  await page.getByLabel("What’s this for?").fill(description);
  await page.getByRole("button", { name: "Groceries", exact: true }).click();
  await page.getByRole("button", { name: "Save expense" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

/** Resolve a <select> option by visible text (labels include " (you)"). */
async function selectByText(page: Page, label: string, text: string): Promise<void> {
  const select = page.getByLabel(label);
  const value = await select.locator("option", { hasText: text }).first().getAttribute("value");
  await select.selectOption({ value: value ?? "" });
}

async function expectNet(page: Page, text: string): Promise<void> {
  await page.goto("/home");
  await expect(page.getByText(text)).toBeVisible();
}

/** Minimal RFC 4180 parser (quoted fields, doubled quotes). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const body = text.replace(/^\uFEFF/, "").trim();
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (quoted) {
      if (c === '"') {
        if (body[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); field = ""; rows.push(row); row = []; }
    else if (c !== "\r") field += c;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

test("settlements, recurring draft confirm, CSV recomputation", async ({ browser }) => {
  const aaravCtx: BrowserContext = await browser.newContext();
  const meeraCtx: BrowserContext = await browser.newContext();
  const rohanCtx: BrowserContext = await browser.newContext();
  const aarav = await aaravCtx.newPage();
  const meera = await meeraCtx.newPage();
  const rohan = await rohanCtx.newPage();

  try {
    await signup(aarav, "Aarav");
    const code = await createHousehold(aarav, "Flat 6-8");
    await signup(meera, "Meera");
    await joinHousehold(meera, code);
    await signup(rohan, "Rohan");
    await joinHousehold(rohan, code);

    // E1: ₹900 equal-all, paid by Aarav.
    await addExpense(aarav, "900.00", "Weekly groceries");
    await expectNet(aarav, "You are owed ₹600.00 overall");

    // ---- Phase 6: partial settlement --------------------------------
    await aarav.goto("/settle");
    await expect(aarav.getByText("Suggestion, not a payment").first()).toBeVisible();
    // Suggested transfer is Meera → Aarav ₹300; record only ₹100 of it.
    // (The first suggestion in the list is Rohan's — scope to Meera's row.)
    await aarav
      .locator("li", { hasText: "Meera pays" })
      .first()
      .getByRole("button", { name: "Record this" })
      .click();
    await expect(aarav.getByLabel("Amount received / paid")).toHaveValue("300.00");
    await aarav.getByLabel("Amount received / paid").fill("100.00");
    await aarav.getByRole("button", { name: "Mark as paid" }).click();
    await expect(aarav.getByText("Settlement recorded.")).toBeVisible();
    await expectNet(aarav, "You are owed ₹500.00 overall");
    await expectNet(meera, "You owe ₹200.00 overall");

    // ---- Phase 6: oversized settlement with confirmation ------------
    await aarav.goto("/settle");
    await selectByText(aarav, "Payer", "Rohan");
    await selectByText(aarav, "Payee", "Aarav");
    await aarav.getByLabel("Amount received / paid").fill("400.00");
    // Amber overpayment panel appears before anything is recorded.
    await expect(aarav.getByText("This is ₹100.00 more than suggested.")).toBeVisible();
    await expect(aarav.getByText(/After this,/)).toBeVisible();
    // First tap arms the confirm; second tap records.
    await aarav.getByRole("button", { name: "Mark as paid" }).click();
    await expect(
      aarav.getByRole("button", { name: "Confirm & record ₹400.00" }),
    ).toBeVisible();
    await aarav.getByRole("button", { name: "Confirm & record ₹400.00" }).click();
    await expect(aarav.getByText("Settlement recorded.")).toBeVisible();
    await expectNet(aarav, "You are owed ₹100.00 overall");
    await expectNet(rohan, "You are owed ₹100.00 overall");
    await expectNet(meera, "You owe ₹200.00 overall");

    // ---- Phase 8: recurring template → draft → confirm once ----------
    await aarav.goto("/bills");
    await aarav.getByRole("button", { name: "Add recurring bill" }).click();
    await aarav.getByLabel("Bill name").fill("Wi-Fi");
    await aarav.getByLabel("Amount", { exact: true }).fill("999.00");
    await aarav.getByRole("button", { name: "Create recurring bill →" }).click();
    await expect(aarav.getByText("Wi-Fi").first()).toBeVisible();
    // A draft exists for the current month.
    await expect(aarav.getByText("Draft", { exact: true }).first()).toBeVisible();
    await aarav.getByRole("button", { name: "Confirm", exact: true }).click();
    await aarav.getByRole("button", { name: "Confirm & create expense" }).click();
    // Confirmed once: badge flips, a second Confirm is not offered.
    await expect(aarav.getByText("Confirmed", { exact: true }).first()).toBeVisible();
    await expect(aarav.getByRole("button", { name: "Confirm", exact: true })).toHaveCount(0);
    await expect(aarav.getByText("1 confirmed · 0 drafts")).toBeVisible();
    // Exactly one Wi-Fi expense exists.
    await aarav.goto("/expenses");
    await expect(aarav.locator("li", { hasText: "Wi-Fi" })).toHaveCount(1);
    // Balances after the ₹999 split (333 each, Aarav paid):
    //   Aarav +766, Meera −533, Rohan −233.
    await expectNet(aarav, "You are owed ₹766.00 overall");
    await expectNet(meera, "You owe ₹533.00 overall");
    await expectNet(rohan, "You owe ₹233.00 overall");

    // ---- Phase 8: CSV export reproduces the in-app balances ---------
    const request = aarav.context().request;
    const [expRes, sharesRes, setRes] = await Promise.all([
      request.get("/api/export?kind=expenses"),
      request.get("/api/export?kind=shares"),
      request.get("/api/export?kind=settlements"),
    ]);
    expect(expRes.ok()).toBe(true);
    expect(sharesRes.ok()).toBe(true);
    expect(setRes.ok()).toBe(true);

    const expenses = parseCsv(await expRes.text());
    const shares = parseCsv(await sharesRes.text());
    const settlements = parseCsv(await setRes.text());
    // Header + 2 expenses (groceries + Wi-Fi), 3 + 3 shares, 2 settlements.
    expect(expenses.length).toBe(3);
    expect(shares.length).toBe(7);
    expect(settlements.length).toBe(3);

    const toPaise = (rupees: string) => Math.round(parseFloat(rupees.replace(/^'/, "")) * 100);
    const net = new Map<string, number>();
    const add = (name: string, paise: number) => net.set(name, (net.get(name) ?? 0) + paise);
    for (const row of expenses.slice(1)) {
      if (row[10] === "true") continue; // deleted
      add(row[5], toPaise(row[6])); // payer +amount
    }
    for (const row of shares.slice(1)) add(row[2], -toPaise(row[3])); // member −share
    for (const row of settlements.slice(1)) {
      if (row[8] === "true") continue; // deleted
      add(row[2], toPaise(row[4])); // payer +amount
      add(row[3], -toPaise(row[4])); // payee −amount
    }
    expect(net.get("Aarav")).toBe(76600);
    expect(net.get("Meera")).toBe(-53300);
    expect(net.get("Rohan")).toBe(-23300);
  } finally {
    await aaravCtx.close();
    await meeraCtx.close();
    await rohanCtx.close();
  }
});
