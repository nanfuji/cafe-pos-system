# QA Report 011 — Re-verification of `20261213000008_qa010_fixes.sql`

- **Date:** 2026-12-13
- **Target Migration:** `supabase/migrations/20261213000008_qa010_fixes.sql`
- **Supabase Project:** `luefzshanffiwmmybwhw`
- **Repository:** `/Users/adnan/Documents/cafe-pos/repo`
- **Test Methodology:** Executed inside a single rolled-back transaction (`BEGIN; ... ROLLBACK;`) using `SET LOCAL ROLE authenticated` and `request.jwt.claims` impersonation. No test data was persisted. No code or migration files were modified.

---

## 1. Re-Test Summary

| Check | Status | Verified Result |
| --- | --- | --- |
| **(1) `create_order` with `p_discount_amount = 2500` & `substitute_ingredient_id` (Oat Milk, `5000`) + idempotency replay** | **PASS** | `subtotal = 20000`, `discount = 2500`, `total = 17500`, `tax = 1875`, `change = 2500`, `duplicate = false`. Stock after sale: `Espresso Beans = 982` (`-18`), `Oat Milk = 820` (`-180`), `Dairy Milk = 1000` (untouched). `inventory_movements` (`reason = 'sale'`): `-18` Espresso Beans, `-180` Oat Milk. Replay with same `p_idempotency_key` returned `duplicate = true` with identical `order_id` and totals. |
| **(2) `cancel_or_refund_order` on substituted order** | **PASS** | Refunded order returned `status = 'refunded'`. Stock after refund: `Espresso Beans = 1000`, `Oat Milk = 1000`, `Dairy Milk = 1000`. `inventory_movements` (`reason = 'refund'`): `+18` Espresso Beans, `+180` Oat Milk; Dairy Milk untouched. |
| **(3) Single overload check in `public`** | **PASS** | `pg_proc` shows exactly `1` overload for `create_order` (7-arg) and `1` overload for `save_product_with_options` (10-arg), both with `prosecdef = true`, `search_path = ""`, and `EXECUTE` granted only to `authenticated` / `service_role`. |

---

## 2. Issue Status Tracking

| Issue ID | Severity | Status | Notes |
| --- | --- | --- | --- |
| **BUG-010-01** | CRITICAL | **VERIFIED FIXED** | `create_order` CTE alias `l` renamed to `line_el`; `42702` resolved. |
| **BUG-010-02** | HIGH | **OPEN (Not in `qa010_fixes`)** | `save_product_with_options` (10-arg) still ignores `p_addons` and does not create/update `'Add-ons'` `option_groups` / `option_choices`. |
| **BUG-010-03** | HIGH | **VERIFIED FIXED** | Stale 6-arg `create_order` and 8-arg `save_product_with_options` overloads dropped. |
| **BUG-010-04** | MEDIUM | **VERIFIED FIXED** | `cancel_or_refund_order` negates `inventory_movements` (`reason = 'sale'`), accurately restoring Oat Milk. |

---

## 3. Unresolved Risks

1. **BUG-010-02 remains open:** Saving products with add-ons via `save_product_with_options` silently drops `p_addons`.
2. **Milk substitution heuristic (`lower(ing.name) like '%milk%'`):** Base ingredients without `'milk'` in the name are not skipped during substitution, and recipes with multiple `'milk'` ingredients skip and sum all of them.
3. **Default substitute quantity (`180`):** Products without a `'%milk%'` recipe item still deduct `180 * qty` when `substitute_ingredient_id` is passed.

*(No system is declared bug-free; `BUG-010-02` still requires remediation and verification.)*
