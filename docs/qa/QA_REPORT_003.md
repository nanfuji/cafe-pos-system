# QA Report 003: Catalog, Inventory, Orders, Payments & `create_order` RPC

Date: 2026-12-11
Scope: `supabase/migrations/20261211000003_catalog_orders_inventory.sql`, `src/domain/pricing.ts`, `src/domain/money.ts`, Supabase project `luefzshanffiwmmybwhw`
Method: Rolled-back SQL test suites (`BEGIN; ... ROLLBACK;`) in Postgres simulating `authenticated` (owner, manager, branch-scoped cashier, business-wide cashier, cross-tenant owner) and `anon` roles via `request.jwt.claims`, `npm test`, `npx tsc --noEmit`, and Supabase security/performance advisors.

## Summary

- **No CRITICAL or HIGH security, cross-tenant leakage, or financial calculation bugs were reproduced** in `20261211000003_catalog_orders_inventory.sql`.
- **Pricing parity:** `create_order` matches `PricingService` (`src/domain/pricing.ts`) across tax-inclusive, tax-exclusive, service charge, percent discount, and half-up rounding test vectors.
- **Tamper & RBAC resistance:** Client-supplied prices/totals are ignored; archived/unavailable/cross-tenant products, choices, and branches are rejected; option group rules (`is_required`, `is_multi`, duplicates, cross-product choices) are enforced; `discounts.apply` is enforced and audited.
- **Inventory & atomicity:** Recipe deductions aggregate across multiple order lines into one `sale` movement per ingredient per order; negative stock on oversell is permitted; failed late steps (e.g., duplicate payment reference) atomically roll back `receipt_counters`, `orders`, `order_items`, and `stock_levels`.
- **RLS & Grants:** Cross-tenant isolation, cashier order-only visibility, hidden `stock_levels`/`recipe_items`/`product_costs` from cashiers, locked direct writes on sales/inventory tables, immutable `business_id`, composite FK cross-tenant blocking, branch scoping, price-change auditing, and `anon` denial all passed.
- **`npm test`:** 12 of 12 passed (`tests/pricing.test.ts`).
- **`npx tsc --noEmit`:** Passed with 0 errors.
- **Confirmed minor findings:** 3 `LOW` findings and 1 `ENHANCEMENT` (see Findings below).

---

## Verification Matrix

### 1. CRITICAL Paths (`create_order` & `src/domain/pricing.ts`)

| Check | Result | Notes |
|---|---|---|
| Tax-inclusive pricing + service charge + discount parity | PASS | Latte (12000) + Large (2000) + Oat (3000) × 2 = 34000; 15% disc = 5100; 10% svc = 2890; 12% incl tax = 3406; total = 31790. Matches `PricingService`. |
| Tax-exclusive pricing + service charge parity | PASS | Subtotal 30000; 5% svc = 1500; 12% excl tax = 3780; total = 35280. Matches `PricingService`. |
| Half-up rounding parity | PASS | 105 × 10% = 10.5 → 11; 94 × 5% = 4.7 → 5; 99 × 12% = 11.88 → 12. Matches `PricingService`. |
| 100% discount (`total = 0`) | PASS | `p_discount_bps = 10000` with `cash` (`tendered = 0`) succeeds with `total = 0`. |
| Price tampering (client `price`, `unit_price`, `line_total`) | PASS | Client-supplied price fields in `p_items` are ignored; DB prices used exclusively. |
| Archived / unavailable / cross-tenant product | PASS | All rejected with `P0002` (`product unavailable`). |
| Cross-tenant branch | PASS | Rejected with `42501` (`permission denied`). |
| Option rules (required, non-multi, duplicate, cross-product, cross-biz, unavailable choice) | PASS | All rejected with `22023`. |
| Idempotency (same business, same key) | PASS | Returns `duplicate: true`, same `order_id` and `receipt_no`, no second order or stock deduction. |
| Idempotency (different business, same key) | PASS | Independent order created with `duplicate: false` and `receipt_no = 1`. |
| Payment validation (insufficient cash, negative tendered, missing ref, `p_payment = null`) | PASS | All rejected with `22023`. |
| Duplicate payment reference `(business_id, method, reference)` | PASS | Rejected with `23505` (`unique_violation`). |
| Discount permission (`discounts.apply`) & audit | PASS | Cashier denied (`42501`); Manager allowed and `audit_logs` row (`action = 'order.discount'`) created. |
| Quantity bounds (`0`, `-1`, `1001`) | PASS | Rejected with `22023`. |
| Sequential receipt numbers per branch | PASS | Branch A1 incremented `1, 2, 3`; Branch A2 started independently at `1`. |

### 2. Inventory & Atomicity

| Check | Result | Notes |
|---|---|---|
| Recipe deduction across multiple lines | PASS | Latte (18g beans) × 1 + Espresso (18g beans) × 2 deducted 54g beans. |
| Single `sale` movement per ingredient per order | PASS | `count(*) = 1` in `inventory_movements` with `delta = -54.000`. |
| Negative stock on oversell & missing initial `stock_levels` row | PASS | Milk (300 → -100) and Cup (no initial row → -2) upserted cleanly. |
| Atomic rollback on late failure | PASS | Duplicate payment reference failure rolled back `receipt_counters` (`last_no` stayed 3) and `orders` (`count` stayed 3). |

### 3. RLS, Grants, Composite FKs & Audit

| Check | Result | Notes |
|---|---|---|
| Cross-tenant read/write on all 13 new tables | PASS | Owner B sees 0 rows of Business A and cannot insert/update Business A rows. |
| Cashier order isolation | PASS | Cashier A1 sees only own orders, `order_items`, and `payments`. |
| Cashier denied `stock_levels`, `inventory_movements`, `recipe_items`, `product_costs` | PASS | All return 0 rows for cashier; catalog (`products`) remains readable. |
| Direct `INSERT`/`UPDATE`/`DELETE` blocked on `orders`, `order_items`, `payments`, `stock_levels`, `inventory_movements`, `receipt_counters` | PASS | All denied (`42501` `insufficient_privilege`), even for Business Owner. |
| `products`, `categories`, `ingredients` cannot be deleted | PASS | Denied (`42501`). |
| `business_id` immutable on catalog/recipe tables | PASS | Column-level `UPDATE` grants block updating `business_id` (`42501`). |
| Composite FKs block cross-tenant references | PASS | `products.category_id`, `recipe_items.ingredient_id`, `option_choices.group_id` referencing Business A from Business B all fail with `23503` (`foreign_key_violation`). |
| Branch-scoped member isolation | PASS | Manager scoped to `br_a1` sees only `br_a1` `orders`, `stock_levels`, and `inventory_movements`; cashier scoped to `br_a1` cannot call `create_order` on `br_a2` (`42501`). |
| Product price change audit trigger | PASS | Updating `price` emits 1 `product.price_change` audit row; updating `name` or setting same `price` emits 0 rows. |
| `anon` role denied on all 13 tables & `create_order` | PASS | All denied (`42501`). |

### 4. Advisors (Security & Performance)

- **Security Advisors:**
  - `rls_enabled_no_policy` (`INFO`): `public.receipt_counters` has RLS enabled with no policies. Intentional (RPC-only; all grants revoked from `anon` and `authenticated`). Remediation link: [0008_rls_enabled_no_policy](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy).
  - `authenticated_security_definer_function_executable` (`WARN`): `public.create_business` and `public.create_order` are `SECURITY DEFINER` callable by `authenticated`. Intentional (both enforce `auth.uid()` and RBAC/branch checks internally). Remediation link: [0029_authenticated_security_definer_function_executable](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable).
- **Performance Advisors:**
  - `unindexed_foreign_keys` (`INFO`): 18 findings across the schema (mostly composite FKs `(col, business_id)` where existing indexes only cover `(col)`). Remediation link: [0001_unindexed_foreign_keys](https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys).
  - `unused_index` (`INFO`): 15 findings (expected on an empty database with no production traffic). Remediation link: [0005_unused_index](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index).

---

## Findings

### L-8 (LOW): `create_order` idempotency replay omits `tendered` and `change`

- **Description:** On first execution (`duplicate: false`), `create_order` returns `tendered` and `change` in the JSONB response. On an idempotent retry (`duplicate: true`), it queries only `public.orders` and omits `tendered` and `change`.
- **Repro steps:**
  1. Call `create_order` with a `cash` payment (`tendered > total`). Observe `tendered` and `change` in the response.
  2. Call `create_order` again with the same `p_idempotency_key`.
- **Expected:** Consistent response shape (including `tendered` and `change` from `public.payments`) so a POS client retrying after a network timeout can still display change due to the customer.
- **Actual:** Response contains `order_id, receipt_no, subtotal, discount, service_charge, tax, total, duplicate: true` without `tendered` or `change`.
- **Root cause:** `supabase/migrations/20261211000003_catalog_orders_inventory.sql` lines 310–314 only read `public.orders` and do not join/select from `public.payments`.
- **Severity:** LOW
- **Affected modules:** `public.create_order` (`20261211000003_catalog_orders_inventory.sql`).
- **Proposed minimal fix:** In the `if found then` branch, select `tendered, change_given` from `public.payments where order_id = v_ex.id` and include `'tendered', v_pay.tendered, 'change', v_pay.change_given` in the returned JSONB.
- **Regression risks:** Minimal; additive fields on the replay JSONB payload.
- **Required tests:** Idempotency retry test asserting `tendered` and `change` match the original response.

### L-9 (LOW): `private.audit_product_price()` retains default `PUBLIC:EXECUTE` grant

- **Description:** `private.audit_product_price()` was created in migration `003` after `revoke all on all functions in schema private from public, anon` ran in migration `001`. While `private` schema has no `USAGE` grant for `public`/`anon` and trigger functions cannot be called directly in SQL, `information_schema.routine_privileges` shows `PUBLIC:EXECUTE` on `private.audit_product_price`.
- **Repro steps:** Query `information_schema.routine_privileges` for `routine_schema = 'private'` and `routine_name = 'audit_product_price'`.
- **Expected:** `EXECUTE` revoked from `public` and `anon`, matching all other functions in `private`.
- **Actual:** `PUBLIC:EXECUTE` is present.
- **Root cause:** Missing `revoke all on function private.audit_product_price() from public, anon;` in `20261211000003_catalog_orders_inventory.sql`.
- **Severity:** LOW
- **Affected modules:** `private.audit_product_price` (`20261211000003_catalog_orders_inventory.sql`).
- **Proposed minimal fix:** Add `revoke all on function private.audit_product_price() from public, anon;` after the function definition.
- **Regression risks:** None; Postgres invokes trigger functions as the table/function security context regardless of `EXECUTE` grants to `PUBLIC`.
- **Required tests:** Query `information_schema.routine_privileges` verifying no `PUBLIC` or `anon` `EXECUTE` grant on `private.*`.

### L-10 (LOW): `mulDivRound` in `src/domain/pricing.ts` can silently lose precision before `isSafeInteger` check

- **Description:** `PricingService.totals` checks `Number.isSafeInteger(v)` only on the final outputs (`subtotal`, `discountAmt`, `serviceCharge`, `tax`, `total`). Inside `mulDivRound(a, num, den)`, `a * num * 2 + den` can exceed `Number.MAX_SAFE_INTEGER` (`9,007,199,254,740,991`) when `a > ~4.5e11` centavos (~4.5 billion PHP) and `num = 10000`, while all final outputs remain below `MAX_SAFE_INTEGER`.
- **Repro steps:** Call `PricingService.totals` with `subtotal = 500_000_000_000` (5e11) and `serviceChargeBasisPoints = 10000` (or `9999`).
- **Expected:** Either `RangeError` is thrown when intermediate products exceed `MAX_SAFE_INTEGER`, or `BigInt` arithmetic is used inside `mulDivRound`.
- **Actual:** `a * num * 2` exceeds `Number.MAX_SAFE_INTEGER` and loses integer precision without throwing.
- **Root cause:** `src/domain/money.ts` line 13 performs `a * num * 2 + den` in IEEE-754 `number` without checking `Number.isSafeInteger(a * num * 2 + den)` or using `BigInt`.
- **Severity:** LOW (unrealistic order amounts for a coffee-shop POS).
- **Affected modules:** `src/domain/money.ts`, `src/domain/pricing.ts`.
- **Proposed minimal fix:** Use `BigInt` inside `mulDivRound` (converting back to `number` and asserting `Number.isSafeInteger`) or assert `Number.isSafeInteger(a * num * 2 + den)`.
- **Regression risks:** Minimal; ensure `mulDivRound` still rejects non-integer or negative inputs if relied upon.
- **Required tests:** Unit test in `tests/pricing.test.ts` verifying exactness or `RangeError` at `subtotal = 5e11`.

### E-1 (ENHANCEMENT): No schema validation on `businesses.settings` tax/service-charge keys

- **Description:** Owners can update `businesses.settings` directly via RLS, and there is no `CHECK` constraint validating `tax_bps`, `service_charge_bps`, or `tax_inclusive`. An owner who writes a malformed value (e.g. `"tax_bps": "12%"` or `"tax_bps": -100`) will not get an error on `UPDATE businesses`, but all subsequent `create_order` calls for that business will fail until `settings` is corrected.
- **Proposed minimal fix:** Add a `CHECK` constraint on `businesses.settings` (or validate in a future `update_business_settings` RPC) ensuring `tax_bps` and `service_charge_bps` (when present) are integers between `0` and `10000` and `tax_inclusive` is boolean.

---

## Unresolved Risks

- **Real PostgREST / Supabase Auth integration:** Tests simulated JWT claims via `request.jwt.claims` inside SQL transactions; end-to-end HTTP calls through PostgREST and `@supabase/supabase-js` were not tested.
- **Concurrency:** Concurrent `create_order` calls on the same `idempotency_key` (advisory lock) and same `branch_id` (`receipt_counters` row lock) were verified by code inspection, not concurrent multi-session execution.
- **Future RPCs:** There are currently no RPCs for inventory restock/adjustment, order cancellation/refund, or `stock_levels` initialization; those workflows remain untested until implemented.
- **Unindexed composite FKs:** 18 `unindexed_foreign_keys` `INFO` findings exist; query plans should be re-evaluated with `EXPLAIN` once production-scale data is present.

This report does not declare the application bug-free.
