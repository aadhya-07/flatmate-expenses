# Supabase — Phase 3 (done 2026-12-01)

Migrations, seed data and database tests for Flatmate Expenses
(BUILD_PLAN.md Phase 3, DATA_MODEL.md v1):

- `migrations/` — versioned schema changes, one file per step. Never
  edit an applied migration; add a forward migration instead.
  - `20261201000000` extensions + IST/capacity/invite-code helpers
  - `20261201000001` core tables (profiles, households, members,
    invites, categories, participant groups)
  - `20261201000002` expenses, shares, attachments, receipt scan jobs
  - `20261201000003` settlements, recurring templates/instances, budgets
  - `20261201000004` audit_events (append-only + immutability trigger)
  - `20261201000005` indexes (DATA_MODEL §10)
  - `20261201000006` RLS policies + private `receipts` bucket policies
  - `20261201000007` SQL allocation, balances, settlement suggestions
  - `20261201000008` transactional functions (households, expenses,
    settlements, recurring confirmation)
  - `20261201000009` explicit grants (least privilege)
- `seed.sql` — synthetic Flat 4B demo household only. Never
  production household data.
- `tests/` — local test harness (no Supabase CLI / Docker in this VM):
  - `setup_auth_shim.sql` — minimal `auth` + `storage` stand-ins so
    migrations run on bare Postgres 16 (real Supabase provides these).
  - `phase3.sql` — 124 assertions: households/invites, expenses and
    allocation, balances/settlements, member lifecycle, recurring
    bills, RLS isolation, audit immutability, allocation parity.
  - `reset_and_migrate.sh` — drops/creates the test database, applies
    the shim + migrations + phase3.sql. Run it with `pnpm test:db`.

No Supabase project exists yet and no credentials are configured.
When a project is created (Phase 4+), point the Supabase CLI at it
and apply `migrations/` with `supabase db push`; the migrations
reference real `auth.users` / `storage.buckets` and need no shim.
