# QA & Security Review Report — QA_REPORT_008

- **Project:** Multi-Tenant Coffee-Shop POS (`/Users/adnan/Documents/cafe-pos/repo`)
- **Supabase Project:** `luefzshanffiwmmybwhw`
- **Scope:** Migration `supabase/migrations/20261213000001_dashboard_trends_and_register.sql` (`petty_cash_entries`, `set_petty_cash`, `get_register_summary`, `get_dashboard_summary`) and modified files (`CatalogRepository.ts`, `OrderRepository.ts`, `ManagementRepository.ts`, `PosScreen.tsx`, `ProductsScreen.tsx`, `DashboardScreen.tsx`, `OrdersScreen.tsx`, `App.tsx`)
- **Note:** This report does not declare the application bug-free. Static review, unit tests, typecheck, and rolled-back database tests were executed; live mobile/web UI rendering was not executed.

---

## 1. Automated & Database Verification Summary

### 1.1 Typecheck & Unit Tests
- `npm run typecheck` (`tsc --noEmit`): **PASS** (exit code 0)
- `npm test` (`jest`): **PASS** (5 suites, 25/25 tests passed: `outbox.test.ts`, `cart.test.ts`, `pricing.test.ts`, `core.test.ts`, `inventory.test.ts`)

### 1.2 Rolled-Back Database Tests (`execute_sql` inside `BEGIN ... ROLLBACK`)
1. **`petty_cash_entries` RLS & Grants — PASS**
   - Cross-tenant `SELECT` by Business B owner on Business A rows returned `0` rows.
   - Branch-restricted Cashier A1 (assigned only to Branch A1) `SELECT` on Branch A2 rows returned `0` rows.
   - Direct `INSERT`, `UPDATE`, `DELETE` by `authenticated` failed with `42501` (`insufficient_privilege`).
   - `anon` role `SELECT` on `petty_cash_entries` and `EXECUTE` on `set_petty_cash` / `get_register_summary` failed with `42501`.
2. **`set_petty_cash` RPC — PASS**
   - User without `payments.process` (`viewer` role with only `reports.view`) rejected with `42501`.
   - Cashier A1 calling `set_petty_cash` on unauthorized Branch A2 rejected with `42501`.
   - Business B owner calling `set_petty_cash` on Branch A1 rejected with `42501`.
   - Negative amount (`-1`) rejected with `22023` (`invalid_parameter_value`).
   - Valid call (`200000`, `'  Opening Float  '`) succeeded, trimmed note, and inserted `audit_logs` (`action = 'register.petty_cash'`, `table_name = 'petty_cash_entries'`, `record_id = '2026-12-13'`).
3. **`get_register_summary` RPC — PASS**
   - Cashier A1 saw only own completed orders (`total_sales = 25000`, `cash_sales = 15000`, `order_count = 2`, `petty_cash = 200000`, `expected_cash_in_register = 215000`).
   - Owner A saw branch-wide completed orders (`total_sales = 50000`, `cash_sales = 40000`, `order_count = 3`, `petty_cash = 200000`, `expected_cash_in_register = 240000`).
   - `cancelled` and `refunded` orders were excluded from `total_sales`, `cash_sales`, and `order_count`.
4. **`get_dashboard_summary` (`sales_trend`) — PASS (timezone & status filtering), FAIL on year boundary (see QA-008-02)**
   - Orders at `2026-12-12 23:30:00+08` and `2026-12-13 02:00:00+08` grouped into `'12-12'` and `'12-13'` in `Asia/Manila` business timezone.
   - `cancelled` and `refunded` orders were excluded.
5. **Security & Performance Advisors (`get_advisors`)**
   - `set_petty_cash`, `get_register_summary`, `get_dashboard_summary` all have `SECURITY DEFINER`, `search_path=""`, and `proacl` restricted to `{postgres,authenticated,service_role}`.
   - Existing `WARN`: `auth_leaked_password_protection` disabled; `authenticated_security_definer_function_executable` (expected for RPCs with internal RBAC checks).
   - `INFO`: `petty_cash_entries` has unindexed FKs `(branch_id, business_id)` and `(updated_by)`.

---

## 2. Confirmed Bugs

### QA-008-01: Auto-archiving empty categories permanently bricks reusing the category name
- **Severity:** MEDIUM
- **Affected Modules:** `src/infrastructure/repositories/CatalogRepository.ts` (`archiveProduct`, `createCategory`, `fetchCatalog`), `src/screens/products/ProductsScreen.tsx`, `public.categories` (`categories_business_id_name_key`)
- **Description:** `CatalogRepository.archiveProduct` sets `categories.archived_at` when the last non-archived product in that category is archived. However, `public.categories` enforces a full (non-partial) unique index `categories_business_id_name_key ON public.categories (business_id, name)`. Because `fetchCatalog` filters `.is('archived_at', null)`, the archived category disappears from the UI, and `createCategory` attempts a plain `INSERT`, which fails with Postgres `23505` (`unique_violation`).
- **Repro Steps:**
  1. Create category `"Coffee"` and product `"Latte"` in `"Coffee"`.
  2. Archive `"Latte"` via `ProductsScreen` -> `CatalogRepository.archiveProduct`.
  3. `"Coffee"` is auto-archived (`archived_at` set) and no longer returned by `fetchCatalog`.
  4. Open `+ Add Product`, select `+ New Category`, enter `"Coffee"`, and save.
- **Expected:** Either the archived `"Coffee"` category is un-archived and reused, or a partial unique index allows creating a new active `"Coffee"` category.
- **Actual:** Confirmed in rolled-back DB test: `INSERT INTO public.categories(business_id, name, sort_order) VALUES (v_biz, 'Coffee', 0)` fails with `23505` (`unique_violation`).
- **Root Cause:** Full unique constraint `(business_id, name)` on `categories` combined with `fetchCatalog` hiding archived categories and `createCategory` not checking/un-archiving existing rows.
- **Proposed Minimal Fix:** Replace `categories_business_id_name_key` with a partial unique index `CREATE UNIQUE INDEX categories_business_id_name_active_key ON public.categories (business_id, name) WHERE archived_at IS NULL;` (or upsert/un-archive in `createCategory`).
- **Regression Risks:** Low; partial unique index preserves uniqueness among active categories while allowing historical archived rows with the same name.
- **Required Tests:** Archive last product in a category, then create a new product with the same category name; verify success and that POS filters show the category again.

### QA-008-02: `get_dashboard_summary` `sales_trend` sorts out of chronological order across year boundaries
- **Severity:** MEDIUM
- **Affected Modules:** `supabase/migrations/20261213000001_dashboard_trends_and_register.sql` (`get_dashboard_summary`), `src/screens/dashboard/DashboardScreen.tsx`
- **Description:** `sales_trend` formats and groups by `to_char(o.created_at at time zone coalesce(v_tz, 'Asia/Manila'), 'MM-DD')` and orders by `1 asc`. Across a year boundary (e.g., Dec 31 to Jan 1 on a `7d` or `30d` window), `'01-01'` sorts before `'12-31'`.
- **Repro Steps:**
  1. Insert completed orders at `2025-12-31 10:00:00+08` (`10000`) and `2026-01-01 10:00:00+08` (`20000`).
  2. Call `public.get_dashboard_summary(v_branch, '2025-12-30 00:00:00+08', '2026-01-02 00:00:00+08')`.
- **Expected:** `sales_trend` ordered chronologically: `12-31` first, `01-01` second.
- **Actual:** Confirmed in rolled-back DB test: returns `[{"day":"01-01","count":1,"total":20000},{"day":"12-31","count":1,"total":10000}]`.
- **Root Cause:** Grouping and ordering by `'MM-DD'` string instead of a full date (`YYYY-MM-DD` / `date_trunc('day', ...)`).
- **Proposed Minimal Fix:** Group and order by `(o.created_at at time zone coalesce(v_tz, 'Asia/Manila'))::date` (or `'YYYY-MM-DD'`), and format `day` as `to_char(..., 'MM-DD')` in the outer projection (or slice `MM-DD` in the client).
- **Regression Risks:** Minimal; preserves `{ day, count, total }` JSON shape.
- **Required Tests:** DB test spanning `2025-12-31` to `2026-01-01` asserting `12-31` precedes `01-01`.

### QA-008-03: `OrdersScreen` "All" (30-day) register tally mixes today's petty cash with 30 days of cash sales
- **Severity:** LOW
- **Affected Modules:** `src/screens/orders/OrdersScreen.tsx` (`getDayWindow`, `loadOrders`)
- **Description:** When `dateFilter === 'all'`, `OrdersScreen` labels the card `"30-Day Register Tally"` and queries `get_register_summary` over the last 30 days, while passing `win.shiftDate` = today's date. `expected_cash_in_register` is therefore `today's petty_cash + 30-day cash_sales`, which is not a meaningful drawer balance.
- **Repro Steps:**
  1. Set petty cash for today (`₱2,000.00`).
  2. Have cash sales from yesterday and today.
  3. Select `"All"` filter on `OrdersScreen`.
- **Expected:** Either omit `Petty Cash` / `Expected Cash in Drawer` in multi-day `"All"` mode, or hide the drawer float tally when `dateFilter === 'all'`.
- **Actual:** Displays `"30-Day Register Tally"` with today's petty cash added to 30-day cash sales.
- **Root Cause:** `getDayWindow('all')` returns `shiftDate: todayStr` and `OrdersScreen` renders the same drawer formula for `'all'`.
- **Proposed Minimal Fix:** In `OrdersScreen.tsx`, hide the `Petty Cash` and `Expected Cash in Drawer` cells when `dateFilter === 'all'`.
- **Regression Risks:** None.
- **Required Tests:** UI check on `OrdersScreen` switching between `Today`, `Yesterday`, and `All`.

### QA-008-04: Editing petty cash amount silently clears existing note
- **Severity:** LOW
- **Affected Modules:** `src/screens/orders/OrdersScreen.tsx` (`openPettyModal`, `savePettyCash`), `supabase/migrations/20261213000001_dashboard_trends_and_register.sql` (`get_register_summary`)
- **Description:** `openPettyModal()` initializes `setPettyNote('')` because `get_register_summary` does not return the existing `note`. Saving an updated amount without re-typing the note overwrites `petty_cash_entries.note` with `null`.
- **Repro Steps:**
  1. Set petty cash to `2000.00` with note `"Opening float"`.
  2. Re-open `Edit Petty Cash`, change amount to `2500.00`, leave note blank, and save.
- **Expected:** Existing note is pre-filled in the modal and preserved unless cleared by the user.
- **Actual:** Modal opens with empty note; saving overwrites `note` with `null`.
- **Root Cause:** `get_register_summary` does not return `petty_cash_note` and `openPettyModal` always resets `pettyNote` to `''`.
- **Proposed Minimal Fix:** Return `petty_cash_note` from `get_register_summary` and pre-fill `pettyNote` in `openPettyModal`.
- **Regression Risks:** Minimal; additive field in JSON response.
- **Required Tests:** Edit petty cash amount without touching note and verify `petty_cash_entries.note` is preserved.

---

## 3. Unresolved Risks & Observations

1. **Device Timezone vs Business Timezone (`OrdersScreen.tsx`, `DashboardScreen.tsx`):** `getDayWindow` and `getDateWindow` compute midnight boundaries using the device's local `Date.setHours(0,0,0,0)` rather than `activeContext.business.timezone`. If a manager accesses the app from a device in a different timezone than the business, `p_start`/`p_end` and `shiftDate` will not align with business days.
2. **Migration Grant Hygiene (`20261213000001_dashboard_trends_and_register.sql`):** `get_dashboard_summary` does not repeat `REVOKE ALL ... FROM PUBLIC, ANON; GRANT EXECUTE ... TO AUTHENTICATED;`. Postgres preserved the existing ACL from `20261212053900`, so `anon` is currently blocked, but future migrations that drop/recreate the function must include explicit grants.
3. **Tab Bar Safe-Area Layout (`App.tsx`):** `tabBarStyle: { height: 64, paddingBottom: 6 }` was not tested on physical/simulator iOS devices with a bottom home indicator; fixed `height: 64` can crowd labels on devices with large bottom safe-area insets.
4. **Live UI / Offline Flow:** `PosScreen.tsx`, `ProductsScreen.tsx`, `DashboardScreen.tsx`, and `OrdersScreen.tsx` were reviewed statically only; runtime rendering, gesture/keyboard behavior, and offline outbox sync with the new `fetchRecentOrders` options were not executed in a simulator/browser.
