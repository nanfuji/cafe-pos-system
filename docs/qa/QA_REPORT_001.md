# QA Report 001: foundation migration and pricing domain

Date: 2026-12-11
Scope: `supabase/migrations/20261211000001_foundation_tenancy_rbac.sql`, `src/domain/pricing.ts`, `src/domain/money.ts`
Project: `luefzshanffiwmmybwhw`

## Summary

- **No CRITICAL or HIGH issues were found.**
- Cross-tenant isolation, privilege escalation and anon access all held in the 45 RLS/RPC checks I ran.
- `npm test`: 10 of 10 pass. `npx tsc --noEmit`: clean, no output.
- **Issues found:** 3 MEDIUM, 4 LOW, 5 ENHANCEMENT. All are listed below.
- This is not a claim that the app is bug-free. See "Unresolved risks".

## Method

- **DB tests:** one transaction. I inserted 4 fixture users into `auth.users` and created two businesses, A and B, through `create_business`. I added a cashier to A by direct insert as the postgres role. I then switched between the owner, cashier, outsider, anon and no-`sub` roles with `set local role` and `request.jwt.claims`. I ended with `ROLLBACK`.
- **Cleanup check:** afterwards `auth.users`, `businesses` and `audit_logs` all had 0 rows.
- **Static checks:** I ran `get_advisors` for security and performance, and reviewed the migration and pricing code by hand.

## Verified behaviour (PASS)

| Check | Result |
|---|---|
| Cashier updates the business | 0 rows affected |
| Cashier inserts a branch | RLS violation (42501) |
| Cashier updates their own `role_id` | permission denied (no write grant) |
| Cashier self-inserts into another business's `business_members` | permission denied |
| Cashier insert, update or delete on `audit_logs` | permission denied |
| Cashier reads `audit_logs` | 0 rows |
| Cashier updates `roles` or `permissions` | permission denied |
| Cashier inserts or deletes a business directly | permission denied |
| Cashier reads other tenants' branches | 0 rows |
| Cashier reads profiles | sees only their own |
| Outsider reads businesses, branches or members | 0 rows |
| Outsider reads roles | sees only the 5 system role templates |
| Owner A inserts a branch into B | RLS violation |
| Owner A moves a branch to B | RLS violation |
| Owner A changes a business `id` | RLS violation |
| Owner A deletes a branch | permission denied |
| Owner B reads audit logs | sees only B's rows |
| anon reads `businesses` or `permissions` | permission denied |
| anon calls `create_business` | permission denied |
| anon inserts into `profiles` | permission denied |
| anon calls `private.is_member` | permission denied for schema `private` |
| Authenticated role with no `sub` calls `create_business` | 28000 "not authenticated" |
| `create_business` with a name over 120 characters | CHECK violation, no partial rows |
| `handle_new_user` trigger | created a profile for each of the 4 fixture users |
| `search_path` on every SECURITY DEFINER function | set to `''` (confirmed in source) |
| Security advisor | one WARN only, for `create_business` (see M-3 below) |

## Issues

### M-1 (MEDIUM): soft-deleted businesses remain fully visible and usable
- **Description:** `deleted_at` is never checked by `is_member`, `has_permission`, `can_access_branch`, or the `businesses_select` policy.
- **Repro:** As owner A, run `update businesses set deleted_at=now()`. Then `select * from businesses where deleted_at is not null` still returns the row. All child data stays accessible and writable.
- **Expected:** A soft-deleted business is invisible and inaccessible to its members.
- **Actual:** Nothing changes except the timestamp.
- **Root cause:** The helper functions and policies ignore `deleted_at`.
- **Affected modules:** every future table that uses these helpers.
- **Minimal fix:** In each helper, join `public.businesses` and add `and b.deleted_at is null`. Alternatively, add `deleted_at is null` to `businesses_select`. The helper change is better because it covers child tables.
- **Regression risks:** Restoring a deleted business then needs a definer RPC. The extra join costs a little performance per policy check.
- **Tests:** after soft delete, member select returns 0 rows, and branch and order inserts are denied.

### M-2 (MEDIUM): a business owner can rewrite immutable and unvalidated business columns
- **Description:** `businesses_update` has no column restriction. With `business.manage`, a user can change `created_by` (the owner reassigned to an arbitrary user, confirmed), `deleted_at`, `created_at`, `currency`, `timezone` and `settings`.
- **Repro:** As owner A, run `update businesses set created_by='<any uid>'`. It succeeds (1 row). `currency='XX'` is also accepted, and so is any `timezone` string.
- **Expected:** Identity and audit columns are immutable. Currency and timezone are validated.
- **Root cause:** Only row-level policies exist, with no column grants or triggers. There are no CHECKs on `currency`, `timezone` or `business_type`.
- **Affected modules:** businesses, and every report that formats money or time.
- **Minimal fix:**
  - `revoke update on public.businesses from authenticated`.
  - Then `grant update (name, business_type, currency, timezone, settings) on public.businesses to authenticated`.
  - Add `check (currency ~ '^[A-Z]{3}$')`, plus validation of `timezone` against `pg_timezone_names` in an RPC.
  - Add an `updated_at` trigger.
- **Regression risks:** Low. This changes what clients may update.
- **Tests:** an update of `created_by` is denied, and an invalid currency is rejected.

### M-3 (MEDIUM): `create_business` has no abuse controls or input validation
- **Description:** Any authenticated user can create unlimited businesses. This includes anonymous-sign-in users if that feature is enabled. `p_business_type` is stored without validation, and the name is not length-checked before insert.
- **Repro:** I created 3 businesses in one call, plus one with `business_type='<script>'`. All succeeded.
- **Expected:** A per-user limit and an allowed-value list.
- **Actual:** No limit, no allowed-value list.
- **Root cause:** The function inserts whatever it is given.
- **Minimal fix:**
  - Add `check (business_type in (...))`.
  - Count the caller's existing owned businesses inside the RPC and cap them.
  - Disable anonymous sign-in, or have the RPC reject `auth.jwt()->>'is_anonymous' = 'true'`.
- **Regression risks:** The cap needs a product decision. The existing advisor WARN is expected, because the function is intentionally callable by `authenticated`.
- **Tests:** the 11th business fails. An anonymous JWT is rejected. An invalid type is rejected.

### L-1 (LOW): no `updated_at` trigger
- **Description:** `updated_at` columns exist but nothing maintains them.
- **Minimal fix:** a single shared trigger function.
- **Tests:** an update changes `updated_at`.

### L-2 (LOW): inactive members and branch scoping
- **Description:** `branch_ids` is never validated against the member's `business_id`. `can_access_branch` also does not check that the branch belongs to `p_business`.
- **Impact:** None yet, because there are no member-write RPCs. It becomes a cross-tenant risk once those RPCs exist.
- **Minimal fix:** validate `branch_ids` inside the member RPC. Make `can_access_branch` join `branches` on `business_id`.
- **Tests:** a foreign branch id is rejected.

### L-3 (LOW): the owner role can be removed, and there is no last-owner guard
- **Description:** No write paths exist yet, so there is no impact today.
- **Action:** when the member-management RPC is built, enforce at least one active owner. Add a regression test.

### L-4 (LOW): 3 unindexed foreign keys and 1 unused index (performance advisor, INFO)
- **Unindexed foreign keys:** `business_members.role_id`, `businesses.created_by` and `role_permissions.permission_code`.
- **Unused index:** `audit_logs_business_idx`. This is expected on an empty database. Keep it.
- **Minimal fix:**
  - Add an index on `role_permissions(permission_code)`. Cascading deletes also benefit.
  - Add an index on `business_members(role_id)`.
  - Add an index on `businesses(created_by)`.
- **Note:** `has_permission` joins `role_permissions` on the primary key `(role_id, permission_code)`, so it is already covered.

### Pricing: P-1 (MEDIUM): no guard against precision loss or non-finite rates
- **Description:** `mulDivRound` computes `a*num*2` without checking that the result is a safe integer.
- **Repro:** Overflow exceeds 2^53 at around 3.7e11 centavos (about PHP 3.7 billion) with 12% tax. `subtotal`, `net` and `total` are never `assertSafeInteger`'d after arithmetic.
- **Also confirmed:**
  - `NaN` rates pass the constructor, because `NaN < 0` is false. The totals then become `NaN`.
  - Fractional basis points are accepted, for example `mulDivRound(1000, 12.5, 10000)` returns 1.
  - Percent discount `basisPoints` is not required to be an integer.
- **Impact:** Realistically small, since the server recomputes the totals. It must not be copied into server code unguarded.
- **Minimal fix:**
  - Validate rates with `Number.isInteger`.
  - Check `Number.isSafeInteger` on results, or move to BigInt.
  - Reject quantity above a sensible cap.
- **Tests:** NaN, fractional and huge inputs throw.

### Pricing observations (ENHANCEMENT, not bugs)
- **E-1: inclusive tax is correct for the tested cases.** Example: 11200 at 12% gives tax 1200 and total 11200. Per-line rounding is not done, only per-order. This is a legal-compliance decision for BIR and PH VAT receipts. Document it.
- **E-2: negative option deltas** (for example, "no milk, -10") are rejected by `assertCentavos`. If these are wanted, they need a separate rule with a floor of 0 on the unit price.
- **E-3: discount order.** The discount is applied before the service charge and before inclusive-tax extraction. PH Senior/PWD discounts need VAT exemption instead, which is not modelled.
- **E-4: `productName`** is not validated (empty or very long strings). `CartLine` has no `productId`.
- **E-5: test gaps.** There are no tests for:
  - rounding at .5 boundaries
  - 0-total orders
  - 100% discount
  - non-integer rates
  - very large values
  - inclusive tax with service charge

  Property tests (fast-check) would catch most of these.

## Unresolved risks (not tested or out of scope)

- Real PostgREST/JWT behaviour (all roles were simulated through `request.jwt.claims`).
- Auth settings: email confirmation, anonymous sign-in, and password policy.
- Concurrency, and whether `create_business` is idempotent under retry.
- No write RPCs exist yet for members, roles or audit. Their security will need its own review.
- Cross-tenant checks for future tables (orders, payments, inventory) do not exist yet.
- The server-side pricing implementation does not exist yet. The client pricing code must never be trusted.
- Storage buckets, Realtime and Edge Functions were not reviewed.
- Rate limiting and brute-force protection are not covered.
- Backups and PITR on the free plan.
- Migration idempotency and a rollback or down path.
- The `private` schema grants `usage` to `authenticated`. This is safe today because each function checks `auth.uid()`, but each new function must be checked individually.
