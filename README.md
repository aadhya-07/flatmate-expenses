# Flatmate Expenses

Mobile-first installable PWA for flatmates to split expenses, track
balances and settle up. N-member households, four split methods
(equal-all, equal-selected, custom amounts, percentages), integer paise
throughout, recurring bills, receipt OCR (suggestions only), budgets,
reports, CSV export and an audit trail.

Docs (source of truth, in order): `PRD.md` → `DATA_MODEL.md` →
`ARCHITECTURE.md` → `BUILD_PLAN.md` → Stitch extraction. The working
copies live in `~/workspace/user/files/` and
`~/workspace/flatmate-expenses/`; locked decisions are in
`~/workspace/flatmate-expenses/docs/DECISIONS.md`.

## Stack

Next.js 16.4 (App Router, `proxy.ts` — not `middleware.ts`), React 19.3,
TypeScript strict, Tailwind CSS 4, shadcn/ui, Zod 4, Supabase
(Postgres + Auth + Storage + Realtime), TanStack Query 5, pnpm.

## Status

- **Phase 0** — decisions locked in `DECISIONS.md` (settlement sign
  follows DATA_MODEL §2.1; merchant 120 chars; group 50 chars; no phone
  number in auth; Stitch onboarding style; Stitch amounts are dummy,
  never hardcoded). Phase 0 defaults for the remaining open items are
  recorded there, awaiting the user's confirmation.
- **Phase 1** — scaffold done: repo layout, Tailwind tokens from the
  Stitch extraction (light "Shared Notebook" / dark "Shared Ledger"),
  Inter, PWA manifest + placeholder icons, Supabase clients stubbed.
- **Phase 2** — pure financial core done (`src/lib/money`,
  `src/lib/dates`, `src/domains/splits`, `src/domains/balances`) with
  Vitest coverage including a 10,000-case property test.
- **Phase 3** — database done: 10 versioned migrations (all DATA_MODEL
  §4 tables, household-aware composite FKs, indexes, RLS + least-
  privilege grants, private `receipts` bucket), SQL allocation /
  balances / settlement suggestions matching the TypeScript engine on
  every shared fixture, and 15 transactional functions (households,
  invites, expenses, settlements, recurring drafts/confirmation) that
  derive the actor from `auth.uid()` and audit in the same transaction.
  Verified by 124 SQL assertions (`pnpm test:db`, local Postgres 16 —
  no Supabase CLI/Docker in this VM, so `supabase test db` is replaced
  by `supabase/tests/reset_and_migrate.sh` + an `auth`/`storage` shim)
  and 14 Vitest TS↔SQL parity tests. No Supabase project exists yet;
  no credentials are configured.
- **Phase 4+** — not started.
- **Phase 4** — auth + households done: Supabase SSR browser/server
  clients, route protection in `src/proxy.ts`, signup (email + password,
  no phone field) / login / logout / password reset, Stitch-style
  onboarding (create household with copyable invite code, or join with
  an 8-char code and one generic error), settings (members, regenerate
  code, leave, profile incl. optional UPI ID, saved groups, appearance).
- **Phase 5** — expenses + balances done: Add Expense bottom sheet
  (keypad, description/merchant, category, IST date, paid-by,
  participants, equal/custom/percentage with live `allocateShares`
  preview — server recomputes via the Phase 3 SQL functions), saved
  participant groups with inactive-member warning, date-grouped ledger
  with PRD §5.4 filters + pagination, edit/duplicate/soft-delete with
  6-second undo, restore via Include deleted, audit history, version-
  conflict screen (Reload + explicit Overwrite), Home (month selector,
  per-member net positions, suggested transfers labelled as
  suggestions, monthly overview, draft-bills checklist and budget bars
  when they exist, recent activity, empty/error states).
- **Backends** — two, selected by env: `supabase` (real project via
  `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY`) and
  `local` (dev/E2E only, `LOCAL_DEV_DATABASE_URL` pointing at local
  Postgres with the Phase 3 migrations; direct `pg` access with the
  `app.current_user_id` auth shim, scrypt-hashed passwords in a
  dev-only `local_dev_credentials` table, HMAC-signed dev-session
  cookie). With neither configured the app shows a setup notice.
  **Still needed for production: a real Supabase project** (create it,
  set the two `NEXT_PUBLIC_*` vars + `SUPABASE_SERVICE_ROLE_KEY`,
  run the migrations, configure Auth email templates/redirects) — see
  "Develop" below. No deployment yet.

## Develop

```bash
pnpm install
pnpm dev        # http://localhost:3000
pnpm typecheck
pnpm lint
pnpm test       # vitest run (unit + TS↔SQL parity; parity skips if no DB)
pnpm test:db    # full database suite on a clean local Postgres
pnpm build
pnpm exec playwright test   # E2E smoke (Phase 4–5): signup → household
                            # → joins → equal/custom/percentage expenses
                            # → balances match hand calculation; local
                            # backend only, DB reset by global setup
```

Copy `.env.example` to `.env.local` when a Supabase project exists
(Phase 3). Never put the service-role key in `NEXT_PUBLIC_*` or in the
browser bundle. For local development without a Supabase project, set
only `LOCAL_DEV_DATABASE_URL` in `.env.local` (see `.env.example`).

> **Environment quirk (this VM):** `pnpm add` / `pnpm install` fail
> with `EPERM … chown` when the project directory or lockfile is owned
> by group `nogroup` — the overlay filesystem rejects chown to that
> gid. Fix: `chgrp root <project dir> pnpm-lock.yaml
> node_modules/.modules.yaml` (done for this repo). `pnpm install`
> tolerates the remaining non-fatal EPERM on
> `node_modules/.pnpm/lock.yaml.*` and exits 0.
>
> **VM restarts wipe system packages** (they live outside `~`):
> after a restart, `pnpm` may be gone (reinstall with
> `npm install -g pnpm@10.9.0` — the version pinned by
> `packageManager` in `package.json`) and local Postgres 16 may be
> gone too (`apt-get install -y postgresql-16`, then start the
> cluster with `pg_ctlcluster 16 main start` and set the postgres
> password with `sudo -u postgres psql -c "alter user postgres
> password 'flatmate_test'"` before `pnpm test:db`). Playwright's
> headless-shell Chromium is also not downloaded in this VM — the
> config points at the full Chromium already in the cache
> (`~/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`).
>
> **Cache Components gotcha (Next.js 16):** any route that reads the
> session cookie at request time must carry
> `export const instant = false` (layout or page), or dev logs
> "encountered runtime data during prerendering" and navigations
> break. All session-reading routes in this app already carry it.

## Money rules (non-negotiable)

- All money is integer paise (`bigint` in Postgres, safe integers in
  TypeScript). Never use floating-point arithmetic for money.
- Shares must sum exactly to the expense total. Equal splits give
  remainder paise to the first participants by `allocation_order`;
  percentage splits use integer basis points + largest remainder.
- Net position = paid − shares + settlements paid − settlements
  received. Household net positions always sum to 0.
- The browser only previews shares/balances; the server and database
  recompute and validate them.

## PWA icons

`public/icons/*` are placeholder indigo tiles with a ₹ mark, generated
for the manifest. Replace with proper artwork in Phase 10.
