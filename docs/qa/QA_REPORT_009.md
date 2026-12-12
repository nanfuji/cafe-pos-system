# QA Report 009 — Strict Owner/Admin RBAC & Updated Screens/Repositories

**Date:** 2026-12-13  
**Scope:**
- Migration: `supabase/migrations/20261213000003_rbac_owner_admin_strict.sql` (applied on Supabase project `luefzshanffiwmmybwhw` as `20261212201700_rbac_owner_admin_strict`)
- Repositories: `src/infrastructure/repositories/CatalogRepository.ts`, `src/infrastructure/repositories/OrderRepository.ts`
- Screens: `OrdersScreen.tsx`, `ProductsScreen.tsx`, `PosScreen.tsx`, `DashboardScreen.tsx`, `InventoryScreen.tsx`, `SettingsScreen.tsx`
- Automated checks: `npm run typecheck`, `npm test`

---

## 1. Test Execution Summary

### 1.1 Typecheck & Unit Tests
- `npm run typecheck` (`tsc --noEmit`): **PASS** (exit code 0).
- `npm test` (`jest`): **PASS** — 5/5 test suites, 25/25 tests passed (`outbox.test.ts`, `cart.test.ts`, `pricing.test.ts`, `core.test.ts`, `inventory.test.ts`).

### 1.2 Database RBAC & Order Pricing Verification (Rolled-Back Transaction)
All database tests were executed inside a single transaction ending with `ROLLBACK` on project `luefzshanffiwmmybwhw`, using fixture users (`owner`, `admin`, `manager`, `cashier`) in `auth.users` and `set local role authenticated` with `request.jwt.claims`.

| Test Case | Result | Observed Output |
|---|---|---|
| Role permissions check (`role_permissions`) | **PASS** | `manager` has `discounts.apply`, `inventory.manage`, `orders.create`, `orders.manage`, `payments.process`, `reports.view` (no `products.manage`, no `employees.manage`). `owner` and `admin` have both. |
| `owner` insert/update `products`, `option_groups`, `option_choices` | **PASS** | Allowed for all three tables. |
| `admin` insert/update `products`, `option_groups`, `option_choices` | **PASS** | Allowed for all three tables. |
| `manager` INSERT `products` | **PASS** | Denied with `42501` (`new row violates row-level security policy for table "products"`). |
| `manager` INSERT `option_groups` | **PASS** | Denied with `42501` (`new row violates row-level security policy for table "option_groups"`). |
| `manager` INSERT `option_choices` | **PASS** | Denied with `42501` (`new row violates row-level security policy for table "option_choices"`). |
| `manager` UPDATE `products`, `option_groups`, `option_choices` | **PASS (RLS silent 0-row block)** | PostgreSQL RLS `USING` clause blocked all three updates (`row_count = 0`; `price` remained `15000`, `option_groups.name` remained `'Serving'`, `price_delta` remained `5000`). Note: PostgreSQL `UPDATE` blocked by RLS `USING` affects 0 rows without raising `42501`. |
| `manager` call `update_member_role(...)` (deactivate cashier) | **PASS** | Denied with `42501` (`permission denied`). |
| `create_order` with Serving (`Iced`, +0) + Add-on (`Sub Oat Milk`, +5000) + order note | **PASS** | Latte (`15500`) + `Iced` (`0`) + `Sub Oat Milk` (`5000`) × qty `2` = `41000` centavos; `orders.notes = 'Less ice, extra hot foam'`; `order_items.options` recorded both choices accurately. |

---

## 2. Confirmed Bugs & Findings

### BUG-001 (MEDIUM): `CatalogRepository.syncProductOptions` is non-atomic and regenerates choice UUIDs
- **Description:** `syncProductOptions` performs multiple sequential client-side queries (delete `'Add-ons'` group, insert new `'Add-ons'` group, insert `option_choices`) without a database transaction.
- **Repro Steps:**
  1. Edit an existing product that already has `'Add-ons'` choices.
  2. Call `syncProductOptions` where the `option_choices` insert fails (e.g., network drop or invalid choice).
- **Expected:** Either all option changes succeed or none are applied, and unchanged choices retain their UUIDs.
- **Actual:** Lines `199-206` delete the existing `'Add-ons'` group before lines `209-232` insert the replacement group and choices. A failure in the insert leaves the product with no `'Add-ons'` at all. Furthermore, deleting and re-inserting generates new `option_choices.id` UUIDs on every save, which can invalidate `choice_ids` cached in offline-queued orders.
- **Root Cause:** Multi-step mutation implemented in TypeScript via separate PostgREST calls instead of a single Postgres RPC.
- **Severity:** MEDIUM
- **Affected Modules:** `src/infrastructure/repositories/CatalogRepository.ts#L157-L234`
- **Proposed Minimal Fix:** Move `syncProductOptions` into a Postgres RPC that runs inside a single transaction and upserts/updates existing choices rather than deleting and recreating the `'Add-ons'` group on every edit.
- **Regression Risks:** Low; requires aligning `CatalogRepository.syncProductOptions` with the new RPC signature.
- **Required Tests:** Integration test verifying rollback on invalid choice input and preservation of `option_choices.id` for unchanged add-ons.

---

### BUG-002 (MEDIUM): `ProductsScreen.handleSave` can create duplicate products if `syncProductOptions` fails
- **Description:** When creating a new product, `handleSave` calls `repo.createProduct(...)` and then `repo.syncProductOptions(...)`. If `syncProductOptions` throws an error, the modal stays open with `editingProduct === null`.
- **Repro Steps:**
  1. Open "+ Add Product" in `ProductsScreen`, fill in product details and add-ons.
  2. Trigger a failure during `syncProductOptions` (e.g., transient network error).
  3. Tap "Save" again.
- **Expected:** Retrying "Save" updates the already-created product or prevents duplicate creation.
- **Actual:** `createProduct` is called a second time, creating a duplicate product row in `products`.
- **Root Cause:** `editingProduct` is not updated with the newly created product ID before `syncProductOptions` runs (`src/screens/products/ProductsScreen.tsx#L150-L175`).
- **Severity:** MEDIUM
- **Affected Modules:** `src/screens/products/ProductsScreen.tsx#L150-L175`
- **Proposed Minimal Fix:** Combine product creation and option syncing into one atomic RPC, or persist the created `productId` in component state immediately after `createProduct` succeeds so a retry takes the `updateProduct` path.
- **Regression Risks:** Low.
- **Required Tests:** Unit/component test mocking `createProduct` success + `syncProductOptions` failure, followed by retry.

---

### BUG-003 (LOW): `PosScreen` does not clear `orderNotes` on "Clear" cart or offline order enqueue
- **Description:** `orderNotes` is cleared on online order submission (`setOrderNotes('')` at line 342), but not when queuing an offline cash order or when tapping "Clear" in the cart.
- **Repro Steps:**
  1. Add an item to the cart in `PosScreen` and enter `"Less ice"` in the order note input.
  2. Either tap "Clear" on the cart, or complete a cash order while offline (triggering the `NETWORK_ERROR` offline enqueue fallback).
  3. Start a new order.
- **Expected:** `orderNotes` should be empty for the new order.
- **Actual:** `"Less ice"` remains in `orderNotes` and is attached to the next order.
- **Root Cause:** Missing `setOrderNotes('')` in `submitOrder` offline catch block (`src/screens/pos/PosScreen.tsx#L353-L358`) and in the cart Clear handler (`src/screens/pos/PosScreen.tsx#L379-L383`).
- **Severity:** LOW
- **Affected Modules:** `src/screens/pos/PosScreen.tsx#L353-L358`, `src/screens/pos/PosScreen.tsx#L379-L383`
- **Proposed Minimal Fix:** Add `setOrderNotes('')` to both handlers.
- **Regression Risks:** None.
- **Required Tests:** Component test verifying `orderNotes` resets on Clear and offline enqueue.

---

### BUG-004 (LOW): `DashboardScreen` auto-fetches and flashes validation error on every keystroke in Custom Date
- **Description:** Selecting "Custom Date" and typing in "From" or "To" triggers `load()` on every keystroke because `customFrom` and `customTo` are dependencies of `load` and `useEffect`.
- **Repro Steps:**
  1. Open `DashboardScreen` and tap "Custom Date".
  2. Edit the "From (YYYY-MM-DD)" field (e.g., backspace one character).
- **Expected:** Validation and fetching occur when "Apply Date Filter" is pressed.
- **Actual:** `load()` runs immediately on each keystroke, `parseYmd` returns `null`, and `errorMsg` flashes `"Enter valid dates as YYYY-MM-DD (To must be on or after From)."`.
- **Root Cause:** `customFrom` and `customTo` are included in `load`'s `useCallback` dependency array (`src/screens/dashboard/DashboardScreen.tsx#L87-L91`).
- **Severity:** LOW
- **Affected Modules:** `src/screens/dashboard/DashboardScreen.tsx#L65-L91`
- **Proposed Minimal Fix:** Decouple draft input state from the applied custom date range state, updating the applied range only on "Apply Date Filter".
- **Regression Risks:** None.
- **Required Tests:** Component test verifying `fetchDashboardSummary` is not called while typing partial dates.

---

## 3. Unresolved Risks & Security Advisor Notes
1. **No automated UI or repository integration tests:** `npm test` only covers domain/service unit tests (`25` tests). None of the 6 React Native screens or Supabase repository methods have automated integration tests against a live/local Postgres instance.
2. **Supabase Security Advisors (`get_advisors`):**
   - `auth_leaked_password_protection` (`WARN`): Leaked password protection (HaveIBeenPwned) is disabled in Supabase Auth settings.
   - `authenticated_security_definer_function_executable` (`WARN`): 10 `SECURITY DEFINER` RPCs are executable by `authenticated` (expected for the RPC architecture; each enforces `auth.uid()` and RBAC internally).
   - `rls_enabled_no_policy` (`INFO`): `public.receipt_counters` has RLS enabled with no policies (intentional, accessed only via `create_order` `SECURITY DEFINER`).
3. **Custom Option Groups Outside `ProductsScreen`:** `ProductsScreen` only reads/syncs `'Serving'` and `'Add-ons'` option groups; any other `option_groups` created directly in DB are not surfaced in the product editor.
4. **Inventory UI Permission Gating:** `InventoryScreen.tsx` does not hide `+ Ingredient` or `Adjust` buttons using `hasPermission('inventory.manage')` (backend RLS/RPC still enforces `42501`, but unauthorized roles with tab access would see actionable buttons that fail on submit).
