# QA Report 002: verification of the QA-001 fixes

Date: 2026-12-11
Scope: `supabase/migrations/20261211000002_qa001_fixes.sql`, `src/domain/pricing.ts`, `tests/pricing.test.ts`
Method: one rolled-back DB transaction with 5 fixture users, the same simulated-role technique as report 001, then `npm test` and `npx tsc --noEmit`.

## Result: all four fixes confirmed, no regressions

- **Fixes:** M-1, M-2, M-3 and P-1 are confirmed fixed, with one residual item in each of M-1, M-3 and P-1 (see "Residual findings").
- **Regression pass:** All 45 earlier checks were re-run. 44 give the expected result. The one that changed, owner A updating `created_by`, is now denied. That is the intended fix. The earlier "owner sets `deleted_at`" probe is now denied too.
- **`npm test`:** 12 of 12 pass.
- **`npx tsc --noEmit`:** clean.
- **Advisors:** the security advisor shows only the expected WARN for `create_business`.
- **Cleanup:** all DB work was in a transaction that ended with `ROLLBACK`. I simulated the roles with `request.jwt.claims`, not real PostgREST.
- **Temporary probe test:** I added one temporary jest file under `tests/` for the P-1 probe and deleted it straight away. `tests/` contains only `pricing.test.ts` again. No code was modified.

## Fix verification

| Fix | Repro | Result |
|---|---|---|
| M-1 soft delete | Set `deleted_at` as postgres, then query as owner A and as cashier C | Owner sees 0 businesses, 0 branches and 0 audit rows for it. Owner's branch insert is denied (RLS). Owner's name update affects 0 rows. Cashier sees 0 rows. PASS |
| M-2 column grants | Owner A updates `created_by`, `deleted_at`, `currency`, `timezone`, `created_at`, or `id` | All denied (42501, permission denied for table `businesses`). PASS |
| M-2 allowed columns | Owner A updates `name`, then `settings` and a valid `business_type` | Both succeed (1 row each). PASS |
| M-2 constraint | `business_type='BAD!'` | CHECK `businesses_type_fmt` fails (23514). PASS |
| M-3 cap | Cashier C creates 5 businesses, then a 6th | 5 succeed. The 6th fails with 54000 "business limit reached". PASS |
| M-3 business type | `<script>`, `Coffee` and null | All fail with 22023 "invalid business type". PASS |
| M-3 name | 200-character name and a blank name | Both fail with 22023 "invalid name". PASS |
| M-3 anonymous | JWT with `is_anonymous:true` | Fails with 42501 "anonymous users cannot create businesses". PASS |
| M-3 non-anonymous | JWT with `is_anonymous:false` | Succeeds. PASS |
| P-1 | Constructor rejects NaN, fractional and negative rates (new test). Totals reject results outside the safe range. | PASS (see below) |

The P-1 probes behaved as follows:
- A 9e15 price throws "amount out of safe range".
- A NaN percent discount throws.
- A 1e9 price with a 1e9 quantity throws.
- Results at 3e11, 4e11 and 1e12 centavos match exact BigInt results.

## Regression checks (original 45)

- **Cross-tenant:** Cashier, outsider and B owner reads are still isolated. Branch insert and move into another business are still denied.
- **Privilege escalation:** Self-promotion and self-inserting into `business_members` are still denied.
- **Audit log:** Insert, update and delete on `audit_logs` are still denied, and non-owners still read 0 rows.
- **Table and role writes:** Writes to `roles` and `permissions` are still denied. Direct business insert and delete are still denied.
- **anon:** Select on `businesses` and `permissions`, `create_business`, `private.is_member` and `profiles` insert are all still denied.
- **No `sub`:** An authenticated JWT without `sub` still gets 28000 from `create_business`.
- **Functions:**
  - `create_business` has no EXECUTE grant for anon or PUBLIC.
  - All 5 SECURITY DEFINER functions still have `search_path=""`.
  - `create or replace` kept the grants.

## Residual findings

- **L-5 (LOW): soft-deleting a business frees the 5-business quota.**
  - **Repro:** the cap counts only rows with `deleted_at is null`, so a user could soft-delete and recreate repeatedly.
  - **Impact:** None today, because no user-facing soft-delete exists. `deleted_at` is no longer user-writable.
  - **Action:** decide the policy when the delete RPC is written. Counting all rows including deleted ones is the simplest rule.
- **L-6 (LOW): the 5-business cap is a check-then-insert race.**
  - **Repro:** two concurrent `create_business` calls by one user could both pass the count and exceed 5.
  - **Fix if it matters:** `pg_advisory_xact_lock(hashtext(v_uid::text))` before the count.
- **L-7 (LOW): fractional percent-discount basis points are still accepted.**
  - **Repro:** `{kind:'percent', basisPoints:12.5}` on a 1000-centavo cart gives a discount of 1.
  - **Fix:** add an `Number.isInteger` check in `discountAmount`.
- **Carried over from report 001, unchanged:**
  - L-1: no `updated_at` trigger.
  - L-2: `branch_ids` and `can_access_branch` are not tied to the business.
  - L-3: no last-owner guard.
  - L-4: unindexed foreign keys.
  - There is still no way to restore or delete a business, since `deleted_at` is not writable. A future definer RPC is needed.
  - Neither `currency` nor `timezone` is changeable by any user now. A future RPC is needed, and it should validate them.
- **M-1 limits:** the join to `businesses` adds a lookup per policy evaluation. This is fine at current scale, but re-check with `EXPLAIN` once there are large tables.
- **Not covered by this check:**
  - Real PostgREST and JWT handling.
  - The Auth dashboard settings. If anonymous sign-in is enabled, the `is_anonymous` claim check is the only guard.
  - Concurrency.
  - Future tables and RPCs.
  - Storage, Realtime and Edge Functions.

This report does not declare the app bug-free.
