#!/usr/bin/env bash
# Phase 3 database tests on a clean local Postgres.
# Real Supabase (`supabase test db` / `supabase db reset`) needs the
# Supabase CLI + Docker, neither of which is available in this VM, so
# this script is the local equivalent: it drops and recreates a test
# database, applies the auth/storage shim, then every migration in
# order, then supabase/tests/phase3.sql. Any failed assertion aborts
# the run (psql ON_ERROR_STOP=1 + RAISE EXCEPTION in the tests).
#
# Usage: bash supabase/tests/reset_and_migrate.sh
#   TEST_DB=flatmate_expenses_test (override with TEST_DB=...)
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DB="${TEST_DB:-flatmate_expenses_test}"

# Password for the postgres superuser so the Vitest integration test
# (tests/integration/phase3-allocation.test.ts) can connect over TCP.
sudo -u postgres psql -v ON_ERROR_STOP=1 -q \
  -c "alter user postgres password 'flatmate_test';"

sudo -u postgres psql -v ON_ERROR_STOP=1 -q \
  -c "drop database if exists \"${DB}\";" \
  -c "create database \"${DB}\";"

echo "== auth/storage shim"
# Files under ~/workspace are not readable by the postgres OS user
# (root-owned tree), so feed SQL via stdin instead of -f.
sudo -u postgres psql -v ON_ERROR_STOP=1 -q -d "$DB" \
  < "$APP_DIR/supabase/tests/setup_auth_shim.sql"

for f in "$APP_DIR"/supabase/migrations/*.sql; do
  echo "== $(basename "$f")"
  sudo -u postgres psql -v ON_ERROR_STOP=1 -q -d "$DB" < "$f"
done

echo "== phase3.sql (database tests)"
sudo -u postgres psql -v ON_ERROR_STOP=1 -d "$DB" \
  < "$APP_DIR/supabase/tests/phase3.sql"

echo "== phase6_8.sql (database tests)"
sudo -u postgres psql -v ON_ERROR_STOP=1 -d "$DB" \
  < "$APP_DIR/supabase/tests/phase6_8.sql"

echo "== security.sql (Phase 9–11 security tests)"
sudo -u postgres psql -v ON_ERROR_STOP=1 -d "$DB" \
  < "$APP_DIR/supabase/tests/security.sql"

echo "ALL PHASE 3 + PHASE 6–8 + PHASE 9–11 DATABASE TESTS PASSED"
