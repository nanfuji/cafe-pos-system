# QA Report 010 — Full Cafe Features Verification (`20261213000007_full_cafe_features.sql`)

- **Date:** 2026-12-13
- **Target Migration:** `supabase/migrations/20261213000007_full_cafe_features.sql` (applied as `20261213103413_full_cafe_features`)
- **Supabase Project:** `luefzshanffiwmmybwhw`
- **Repository:** `/Users/adnan/Documents/cafe-pos/repo`
- **Test Methodology:** All database verification was executed inside rolled-back transactions (`BEGIN; ... ROLLBACK;`) using `SET LOCAL ROLE authenticated` / `SET LOCAL ROLE anon` and `request.jwt.claims` impersonation for `owner`, `admin`, `manager`, `cashier`, and cross-tenant `owner_b`. No test data was persisted. No code or migration files were modified.

---

## 1. Test Summary

| Area | Status | Notes |
| --- | --- | --- |
| **(1) Non-admin RBAC** (`set_petty_cash`, `cancel_or_refund_order`, `adjust_stock`, `save_product_with_options`) | **PASS** (RBAC) / **FAIL** (`save_product_with_options` add-ons regression) | `manager` and `cashier` denied with SQLSTATE `42501` on all 4 RPCs; `owner` and `admin` allowed. However, `save_product_with_options` silently drops `p_addons`. |
| **(2) `create_order`** (`p_discount_amount = 2500`, `substitute_ingredient_id` = Oat Milk) | **FAIL (CRITICAL)** | Every call to the 7-arg `create_order` fails with SQLSTATE `42702: column reference "l" is ambiguous`. |
| **(3) `add_register_expense` + `get_register_summary`** | **PASS** | Recorded ₱150.00 expense (`15000`); `cash_sales = 17500`, `qr_sales = 30000`, `petty_cash = 100000`, `total_expenses = 15000`, `expected_cash_in_register = 102500`. Cross-tenant (`42501`) and `anon` (`42501`) denied. |
| **(4) `get_dashboard_summary`** | **PASS** | Verified with seeded orders (since `create_order` failed): `total_sales = 32500`, `total_cost = 9000`, `gross_profit = 23500`, `total_refunds = 15000`, `cash_sales = 17500`, `qr_sales = 15000`. |
| **(5) `npm run typecheck` & `npm test`** | **PASS** | `tsc --noEmit` exited `0`; Jest ran 5 suites, 26/26 tests passed. |

---

## 2. Confirmed Bugs

### BUG-010-01: `create_order` (7-arg) fails on every invocation with `42702: column reference "l" is ambiguous`
- **Severity:** **CRITICAL** (Complete POS checkout outage)
- **Affected Modules:**
  - `supabase/migrations/20261213000007_full_cafe_features.sql` (`public.create_order`, lines 223, 355, 369)
  - `src/infrastructure/repositories/OrderRepository.ts` (`SupabaseOrderRepository.createOrder`, line 106)
- **Description:**
  `public.create_order(uuid, uuid, jsonb, jsonb, integer, text, bigint)` declares a PL/pgSQL variable `l jsonb;` (line 223) and also uses `l` as the SQL table alias in `from jsonb_array_elements(v_lines) l` inside both `base_deduct` (line 355) and `sub_deduct` (line 369) of the `FOR r IN (...) LOOP`.
- **Repro Steps:**
  1. Authenticate as `cashier` (or `owner`/`admin`) with a valid branch and available product.
  2. Call `public.create_order(v_branch_a, gen_random_uuid(), '[{"product_id": "...", "choice_ids": [], "quantity": 1, "substitute_ingredient_id": "..."}]'::jsonb, '{"method":"cash","tendered":20000}'::jsonb, 0, 'test', 2500)`.
- **Expected:**
  Order is created with `subtotal = 20000`, `discount = 2500`, `total = 17500`, `change = 2500`; `stock_levels` deducts Espresso Beans (`18`) and Oat Milk (`180`) while skipping Dairy Milk; `inventory_movements` records 2 `'sale'` rows.
- **Actual:**
  Postgres aborts with:
  `ERROR: 42702: column reference "l" is ambiguous`
  `DETAIL: It could refer to either a PL/pgSQL variable or a table column.`
  `CONTEXT: PL/pgSQL function public.create_order(uuid,uuid,jsonb,jsonb,integer,text,bigint) line 138 at FOR over SELECT rows`
- **Root Cause:**
  Name collision between PL/pgSQL variable `l` and SQL subquery alias `l` in `create_order`.
- **Proposed Minimal Fix:**
  Rename the SQL table alias in `base_deduct` and `sub_deduct` from `l` to `li` (e.g. `from jsonb_array_elements(v_lines) as li`), and update references inside those two CTEs to `li ->> ...`.
- **Regression Risks:**
  Low; isolated to the `FOR r IN (...)` inventory deduction query in `create_order`.
- **Required Tests:**
  - Execute `create_order` via SQL/RPC with: (a) standard item, (b) `substitute_ingredient_id` + `p_discount_amount > 0`, (c) multiple line items with mixed milk/non-milk substitutes, verifying `stock_levels` and `inventory_movements`.

---

### BUG-010-02: `save_product_with_options` (10-arg) silently drops `p_addons`
- **Severity:** **HIGH** (Feature regression / data loss on product save)
- **Affected Modules:**
  - `supabase/migrations/20261213000007_full_cafe_features.sql` (`public.save_product_with_options`, lines 128–199)
  - `src/infrastructure/repositories/CatalogRepository.ts` (`saveProductWithOptions`, lines 177–192)
- **Description:**
  The new 10-argument `save_product_with_options` accepts `p_addons jsonb default '[]'::jsonb`, but its body never reads `p_addons` and omits the `'Add-ons'` `option_groups` / `option_choices` upsert/delete logic that was present in the previous 8-argument version (`20261212202111_save_product_rpc.sql`).
- **Repro Steps:**
  1. Authenticate as `owner` or `admin`.
  2. Call `public.save_product_with_options(v_biz_a, null, v_cat_a, 'Latte', 15000, true, false, '[{"name":"Extra Shot","price_delta":3000}]'::jsonb, 4500, '[...]'::jsonb)`.
  3. Query `public.option_groups WHERE product_id = v_prod_id AND name = 'Add-ons'`.
- **Expected:**
  An `'Add-ons'` `option_groups` row and `'Extra Shot'` `option_choices` row (`price_delta = 3000`) are created/updated.
- **Actual:**
  `addons_group_created = false`; `p_addons` is completely ignored.
- **Root Cause:**
  When rewriting `save_product_with_options` to add `p_cost` and `p_recipe`, the `Add-ons` block from the 8-arg function was accidentally omitted.
- **Proposed Minimal Fix:**
  Restore the `Add-ons` `option_groups` / `option_choices` management block from `20261212202111_save_product_rpc.sql` into the 10-arg `save_product_with_options`.
- **Regression Risks:**
  Low; restores previously tested behavior while preserving `product_costs` and `recipe_items` writes.
- **Required Tests:**
  - Create product with `p_addons`, update `p_addons` (modify price_delta, add/remove addon), and clear `p_addons = '[]'`, verifying `option_groups` and `option_choices`.

---

### BUG-010-03: Stale function overloads left in `public` for `create_order` and `save_product_with_options`
- **Severity:** **HIGH** (RPC ambiguity / stale code execution)
- **Affected Modules:**
  - `supabase/migrations/20261213000007_full_cafe_features.sql`
  - Database `pg_proc` (`public.create_order`, `public.save_product_with_options`)
- **Description:**
  `CREATE OR REPLACE FUNCTION` with an expanded parameter list creates a new overload rather than replacing the existing function. Both the old 6-arg `create_order` and old 8-arg `save_product_with_options` still exist in `public` with `EXECUTE` granted to `authenticated`.
- **Repro Steps:**
  1. Query `pg_proc` for `proname in ('create_order', 'save_product_with_options')`.
  2. Observe two signatures for each function:
     - `create_order(uuid, uuid, jsonb, jsonb, integer, text)` AND `create_order(uuid, uuid, jsonb, jsonb, integer, text, bigint)`
     - `save_product_with_options(uuid, uuid, uuid, text, bigint, boolean, boolean, jsonb)` AND `save_product_with_options(uuid, uuid, uuid, text, bigint, boolean, boolean, jsonb, bigint, jsonb)`
- **Expected:**
  Only the current 7-arg `create_order` and 10-arg `save_product_with_options` exist.
- **Actual:**
  Both overloads exist. Calling with 6/8 positional arguments in SQL raises `42725: function ... is not unique` (because the new trailing parameters have `DEFAULT` values), and PostgREST clients omitting the new parameters can route to the stale overload.
- **Root Cause:**
  Missing `DROP FUNCTION IF EXISTS` for the old signatures prior to `CREATE OR REPLACE FUNCTION`.
- **Proposed Minimal Fix:**
  Add `DROP FUNCTION IF EXISTS public.create_order(uuid, uuid, jsonb, jsonb, int, text);` and `DROP FUNCTION IF EXISTS public.save_product_with_options(uuid, uuid, uuid, text, bigint, boolean, boolean, jsonb);`.
- **Regression Risks:**
  Any caller not passing the new parameters will use the new overload's `DEFAULT` values (which is the intended backwards-compatible behavior).
- **Required Tests:**
  - Verify `pg_proc` has exactly 1 overload for `create_order` and 1 for `save_product_with_options`.

---

### BUG-010-04: `cancel_or_refund_order` restores base recipe ingredients instead of substituted ingredients
- **Severity:** **MEDIUM** (Inventory accuracy on refund/cancel)
- **Affected Modules:**
  - `public.cancel_or_refund_order` (lines in `20261212053900_phase4_5_inventory_reports_mgmt.sql` / live `pg_proc`)
  - `public.create_order` / `public.order_items`
- **Description:**
  `create_order` deducts `substitute_ingredient_id` (e.g., Oat Milk) instead of the recipe's milk ingredient, and records `substitute_ingredient_id` only as display text in `order_items.options` (`"Sub Oat Milk"`). `cancel_or_refund_order` joins `order_items` to `recipe_items` (`join public.recipe_items ri on ri.product_id = oi.product_id`) and restores the base recipe ingredients (Dairy Milk) rather than the actual `inventory_movements` deducted for that order.
- **Repro Steps:**
  1. Place an order with `substitute_ingredient_id = Oat Milk` (once `BUG-010-01` is fixed).
  2. Refund/cancel the order via `cancel_or_refund_order`.
- **Expected:**
  Inventory restoration matches what was deducted for the order (Oat Milk restored, Dairy Milk untouched) — or `inventory_movements` for `'sale'` are negated.
- **Actual:**
  `cancel_or_refund_order` credits Dairy Milk (`recipe_items`) instead of Oat Milk.
- **Root Cause:**
  `cancel_or_refund_order` computes restock quantities from `recipe_items` rather than negating `inventory_movements` where `order_id = v_ord.id and reason = 'sale'`.
- **Proposed Minimal Fix:**
  In `cancel_or_refund_order`, aggregate `select ingredient_id, sum(-delta) as q from public.inventory_movements where order_id = v_ord.id and reason = 'sale' group by ingredient_id` (with fallback to `recipe_items` only if no `'sale'` movements exist).
- **Regression Risks:**
  Low; improves accuracy for all orders including those whose recipes were edited after the sale.
- **Required Tests:**
  - Create an order with `substitute_ingredient_id = Oat Milk`, refund it, and assert Oat Milk returns to its pre-order `stock_levels.quantity` and Dairy Milk remains unchanged.

---

## 3. Security & Advisor Verification

- **Function `SECURITY DEFINER` & `search_path`:** All 8 inspected RPCs (`add_register_expense`, `adjust_stock`, `cancel_or_refund_order`, `create_order`, `get_dashboard_summary`, `get_register_summary`, `save_product_with_options`, `set_petty_cash`) have `prosecdef = true` and `search_path = ""`.
- **Function Grants:** `EXECUTE` is revoked from `public` and `anon`, and granted to `authenticated` / `service_role`. Verified live `anon` call to `add_register_expense` fails with `42501: permission denied for function add_register_expense`.
- **Supabase Security Advisors (`get_advisors`):**
  - `rls_enabled_no_policy` (`INFO`): `public.receipt_counters` has RLS enabled with no policies (intentional; accessed only via `SECURITY DEFINER`).
  - `authenticated_security_definer_function_executable` (`WARN`): Expected for RPC-first architecture; all functions enforce `auth.uid()` and `private.has_permission` / `private.can_access_branch`.
  - `auth_leaked_password_protection` (`WARN`): Leaked password protection is disabled in Supabase Auth settings.
- **Supabase Performance Advisors (`get_advisors`):**
  - `unindexed_foreign_keys` (`INFO`): `public.register_expenses` foreign key `register_expenses_branch_id_business_id_fkey` on `(branch_id, business_id)` lacks a covering index.

---

## 4. Unresolved Risks & Edge Cases

1. **Milk substitution heuristic (`lower(ing.name) like '%milk%'`):** In `create_order` (lines 359, 366), skipping the base milk ingredient relies on the ingredient name containing `'milk'`. Base ingredients named e.g. `"Whole Dairy"` or `"Half & Half"` will not be skipped (causing double deduction), and recipes containing multiple `'milk'` ingredients (e.g. `"Fresh Milk"` + `"Condensed Milk"`) will skip and sum both into the substitute.
2. **Default substitute quantity (`180`):** When a product has no `'%milk%'` ingredient in its recipe and a `substitute_ingredient_id` is supplied, `create_order` deducts `180 * qty` regardless of ingredient unit.
3. **`create_order` end-to-end DB behavior could not be verified live** due to `BUG-010-01` (`42702` aborting every `create_order` call). Once `BUG-010-01` is fixed, full live verification of `create_order` (discount + substitute + stock deduction + idempotency) must be re-run.
4. **Local unit/typecheck scope:** `npm run typecheck` and `npm test` (26 tests) verify client-side TypeScript types, pricing, cart, outbox, and inventory domain logic, not live Postgres PL/pgSQL RPCs.

*(No system is declared bug-free; re-verification is required after fixing `BUG-010-01`, `BUG-010-02`, and `BUG-010-03`.)*
