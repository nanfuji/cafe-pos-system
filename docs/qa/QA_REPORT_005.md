# QA & Security Review Report — Phase 4 & 5 (QA_REPORT_005)

**Date:** 2026-12-12  
**Scope:** Phase 4 & 5 migration (`supabase/migrations/20261212000001_phase4_5_inventory_reports_mgmt.sql`), TypeScript/React Native modules (`InventoryCalculator.ts`, `InventoryRepository.ts`, `ManagementRepository.ts`, `DashboardScreen.tsx`, `InventoryScreen.tsx`, `OrdersScreen.tsx`, `SettingsScreen.tsx`, `App.tsx`), Supabase project `luefzshanffiwmmybwhw`.  
**Reviewer Mode:** Read-only audit + rolled-back DB verification (`BEGIN; ... ROLLBACK;`). No source or migration files were modified.

---

## 1. Executive Summary

- **Typecheck & Unit Tests:** `npm run typecheck` (`tsc --noEmit`) passed with 0 errors; `npm test` (`jest`) passed 4/4 suites, 24/24 tests.
- **DB Functional & RLS Verification:** 27 of 28 rolled-back SQL test assertions passed across `adjust_stock`, `cancel_or_refund_order`, `get_dashboard_summary`, `update_business_settings`, `invite_member_by_email`, `update_member_role`, and `profiles_select_coworkers`.
- **Confirmed Findings:**
  - **1 CRITICAL** privilege escalation in `update_member_role` / `invite_member_by_email` (an `admin` with `employees.manage` can promote themselves or an accomplice to `owner`).
  - **1 MEDIUM** UI/UX bug in `SettingsScreen.tsx` (modal errors are rendered behind the open modal).
  - **2 LOW** issues (email enumeration via `invite_member_by_email`; device-local timezone in `DashboardScreen.tsx` + integer truncation in `avg_order_value`).
  - **Several INFO / ENHANCEMENT** items from Supabase advisors (`multiple_permissive_policies` on `profiles`, `auth_leaked_password_protection` disabled) and incomplete team-management UI.

---

## 2. Automated Checks & Rolled-Back DB Test Matrix

### 2.1 Repo Checks
- `npm run typecheck`: **PASS** (`tsc --noEmit` exited 0)
- `npm test`: **PASS** (`tests/inventory.test.ts`, `tests/core.test.ts`, `tests/pricing.test.ts`, `tests/cart.test.ts` — 4 suites, 24 tests passed)

### 2.2 Rolled-Back DB Verification (`execute_sql` inside `BEGIN; ... ROLLBACK;`)
All tests used isolated fixture users in `auth.users` and two fixture businesses (Business A with Owner, Admin, Manager [branch A1 only], Cashier [branch A1], Invitee; Business B with Owner B), exercising `anon` and `authenticated` roles with `request.jwt.claims`.

| # | Test Case | Result | Observed Detail |
|---|-----------|--------|-----------------|
| 1a | `adjust_stock` as `anon` | PASS | `42501: permission denied for function adjust_stock` |
| 1b | `adjust_stock` as `cashier` | PASS | `42501: permission denied` |
| 1c | `adjust_stock` cross-business (Owner B on Business A) | PASS | `42501: permission denied` |
| 1d | `adjust_stock` branch access denied (Manager on Branch A2) | PASS | `42501: permission denied` |
| 1e | `adjust_stock` bounds (`restock <= 0`, `waste >= 0`, `adjustment = 0`) | PASS | `22023` rejected for all three |
| 1f | `adjust_stock` updates `stock_levels`, `inventory_movements`, `audit_logs` | PASS | `qty=440.000`, 3 movements, 3 audit logs |
| 2a | `cancel_or_refund_order` as `cashier` | PASS | `42501: permission denied` |
| 2b | `cancel_or_refund_order` cross-business (Owner B) | PASS | `42501: permission denied` |
| 2c | `cancel_or_refund_order` restores recipe stock + writes `refund` movement & `audit_logs` | PASS | Beans restored to `422.000`, Milk to `1000`, 2 `refund` movements, `order.refund` & `order.cancel` audit logs |
| 2d | `cancel_or_refund_order` double-refund prevention | PASS | `22023: order already refunded` |
| 3a | `get_dashboard_summary` as `cashier` | PASS | `42501: permission denied` |
| 3b | `get_dashboard_summary` branch access denied (Manager on Branch A2) | PASS | `42501: permission denied` |
| 3c | `get_dashboard_summary` excludes cancelled/refunded orders; accurate breakdown/top/low-stock | PASS | `total_sales=10000`, `order_count=1`, `avg_order_value=10000`, `low_stock_count=0`, `gcash`, `Espresso` |
| 4a | `update_business_settings` as `admin` | PASS | `42501: permission denied` |
| 4b | `update_business_settings` as `manager` | PASS | `42501: permission denied` |
| 4c | `update_business_settings` bounds (`tax_bps=10001`) & currency (`php`) | PASS | `22023: invalid rate` / `22023: invalid currency` |
| 4d | `update_business_settings` as `owner` updates & writes `audit_logs` | PASS | Currency `USD`, `tax_bps=1000`, 1 `business.settings_update` audit log |
| 5a | `invite_member_by_email` as `manager` | PASS | `42501: permission denied` |
| 5b | `invite_member_by_email` cross-business `branch_ids` (L-2) | PASS | `22023: invalid branch selection` |
| 5d | `update_member_role` last-owner guard (L-3): demote & deactivate | PASS | `22023: cannot remove the last active owner` |
| 5e | `invite_member_by_email` & `update_member_role` write `audit_logs` | PASS | `member.add` & `member.update` audit logs recorded |
| 5f | **Admin self-escalation to Owner via `update_member_role`** | **FAIL** | **CONFIRMED BUG: `admin` escalated self to `owner`** |
| 6a | `profiles_select_coworkers` as `admin` (Business A) | PASS | Sees all 5 Business A members, `sees_b=false` |
| 6b | `profiles_select_coworkers` as `cashier` | PASS | Only sees self (`visible_count=1`) |

---

## 3. Detailed Findings

### [CRITICAL] QA-005-01: Privilege Escalation — `admin` Can Promote Self or Others to `owner`
- **Description:** Any user with `employees.manage` (including `admin`, who intentionally lacks `business.manage` and `subscriptions.manage`) can assign the `owner` role via `public.update_member_role` or `public.invite_member_by_email`. Once promoted to `owner`, the attacker gains full `business.manage` and `subscriptions.manage` permissions and can even demote or deactivate the original owner (the L-3 last-owner guard only checks `v_other_owners = 0`, which is satisfied once the attacker is a second active owner).
- **Reproduction Steps:**
  1. Owner A creates Business A and adds User X as `admin` (role `admin` has `employees.manage`).
  2. Authenticate as User X (`admin`).
  3. Call `public.update_member_role(biz_a, m_admin_a, <owner_role_id>, '{}', true)`.
- **Expected:** `42501 permission denied` — a non-owner must not be able to grant the `owner` role (or modify an existing `owner`).
- **Actual:** Call succeeds; User X's `role_id` in `business_members` is updated to `owner`.
- **Root Cause:** `invite_member_by_email` and `update_member_role` in `supabase/migrations/20261212000001_phase4_5_inventory_reports_mgmt.sql` (lines 271–276, 314–323) only check `private.has_permission(p_business, 'employees.manage')` and that `p_role_id` exists, without restricting who can assign or modify the `owner` role (or roles with permissions the caller does not possess).
- **Severity:** **CRITICAL** (Privilege escalation to tenant owner / account takeover of business).
- **Affected Modules:** `supabase/migrations/20261212000001_phase4_5_inventory_reports_mgmt.sql` (`invite_member_by_email`, `update_member_role`), `src/screens/settings/SettingsScreen.tsx` (displays `Owner` chip to `admin` in Add Team Member modal).
- **Proposed Minimal Fix:**
  1. In `invite_member_by_email` and `update_member_role`, look up `v_owner_role` (`roles where business_id is null and key = 'owner'`). If `p_role_id = v_owner_role` or (in `update_member_role`) `v_cur.role_id = v_owner_role`, require `private.has_permission(p_business, 'business.manage')` (or require caller to hold the `owner` role).
  2. More generally, ensure a caller cannot assign a role containing permissions they do not themselves hold.
- **Regression Risks:** Low; `owner` still retains full ability to invite/promote co-owners and manage admins/staff.
- **Required Tests:** Rolled-back DB test verifying `admin` cannot assign `owner` via `invite_member_by_email` or `update_member_role` (`42501`), and `admin` cannot demote/deactivate an `owner`, while `owner` still can.

---

### [MEDIUM] QA-005-02: Modal Validation/RPC Errors Hidden Behind Open Modals in `SettingsScreen.tsx`
- **Description:** In `SettingsScreen.tsx`, `handleCreateBranch`, `handleSaveTax`, and `handleInvite` catch errors and call `setErrorMsg(...)`. However, `errorMsg` is only rendered in the main `ScrollView` (line 182), which is covered by the open `Modal` (`branchOpen`, `taxOpen`, `inviteOpen`). Because `set*Open(false)` is only called on success, any validation or server error leaves the modal open with no visible error message.
- **Reproduction Steps:**
  1. Open Settings -> "Tax & Currency Settings".
  2. Enter `PHP1` or `PH` in Currency (or `150` in VAT %) and tap "Save".
- **Expected:** An error banner is displayed inside the modal explaining the validation/RPC error.
- **Actual:** `setErrorMsg(...)` updates the banner *behind* the modal; the modal remains open with no error feedback.
- **Root Cause:** `SettingsScreen.tsx` reuses page-level `errorMsg` instead of a modal-scoped error state (unlike `InventoryScreen.tsx`, which uses `formError` inside each modal).
- **Severity:** **MEDIUM** (Silent failure UX on settings/branch/invite errors).
- **Affected Modules:** `src/screens/settings/SettingsScreen.tsx` (lines 96–158, 273–348).
- **Proposed Minimal Fix:** Add a `modalError` state cleared when opening/submitting each modal and render `{modalError ? <Banner message={modalError} tone="danger" /> : null}` inside each modal's `ScrollView`.
- **Regression Risks:** Minimal; UI-only state change.
- **Required Tests:** Component/manual test verifying invalid tax rate, invalid currency, and unknown invite email display the error banner inside the active modal.

---

### [LOW] QA-005-03: Email Enumeration Oracle in `invite_member_by_email`
- **Description:** `invite_member_by_email` queries `auth.users` by email and raises `P0002: user account not found for that email` when no account exists. Because any authenticated user can create a free business via `create_business` (gaining `employees.manage`), they can probe whether arbitrary email addresses have registered accounts.
- **Root Cause:** Direct lookup of `auth.users` with distinct error message on miss (`supabase/migrations/20261212000001_phase4_5_inventory_reports_mgmt.sql` lines 281–284).
- **Severity:** **LOW** (Information disclosure / user enumeration).
- **Affected Modules:** `supabase/migrations/20261212000001_phase4_5_inventory_reports_mgmt.sql` (`invite_member_by_email`).
- **Proposed Minimal Fix:** Acceptable for MVP if documented, or replace with a pending-invite table + email invitation flow that returns a generic success message regardless of whether the email is registered.
- **Regression Risks:** Changing to a pending-invite flow requires UI + Auth onboarding changes.
- **Required Tests:** Verify invitation flow behavior for both existing and non-existing emails.

---

### [LOW] QA-005-04: Dashboard Date Window Uses Device Timezone & `avg_order_value` Truncates
- **Description:**
  1. `DashboardScreen.tsx` (`getDateWindow`, lines 16–24) computes midnight using `start.setHours(0, 0, 0, 0)` in the *device's* local timezone rather than `activeContext.business.timezone`.
  2. `get_dashboard_summary` (line 156) computes `v_avg := v_sales / v_count`, which performs integer division (truncating toward zero, e.g., `10001 / 2 = 5000` instead of `5001`).
- **Severity:** **LOW** (Minor reporting discrepancy across timezones / 1-centavo rounding).
- **Affected Modules:** `src/screens/dashboard/DashboardScreen.tsx`, `supabase/migrations/20261212000001_phase4_5_inventory_reports_mgmt.sql`.
- **Proposed Minimal Fix:** Use `round(v_sales::numeric / v_count)::bigint` in SQL and compute `startIso` using `activeContext.business.timezone` (e.g., via `Intl.DateTimeFormat` or server-side `date_trunc('day', now() at time zone biz.timezone)`).
- **Regression Risks:** Low.
- **Required Tests:** Unit test for `getDateWindow` with non-local business timezone; SQL test for `avg_order_value` rounding.

---

## 4. Supabase Advisors & Additional Observations

### 4.1 Security Advisor
- `authenticated_security_definer_function_executable` (**WARN**, 8 functions): `adjust_stock`, `cancel_or_refund_order`, `create_business`, `create_order`, `get_dashboard_summary`, `invite_member_by_email`, `update_business_settings`, `update_member_role`. All 8 have `search_path = ''`, `REVOKE ALL FROM PUBLIC, anon`, `GRANT EXECUTE TO authenticated`, and internal `auth.uid()` + RBAC checks. (Subject to QA-005-01 fix on `invite_member_by_email` and `update_member_role`.)
- `auth_leaked_password_protection` (**WARN**): Leaked password protection (HaveIBeenPwned) is currently disabled in Supabase Auth settings. **Recommendation:** Enable in Supabase Dashboard -> Auth -> Password Security.
- `rls_enabled_no_policy` (**INFO**): `public.receipt_counters` has RLS enabled with no policies (intentional; accessed only inside `SECURITY DEFINER` `create_order`).

### 4.2 Performance Advisor
- `multiple_permissive_policies` (**WARN**): `public.profiles` has two permissive `SELECT` policies for `authenticated`: `profiles_select` and `profiles_select_coworkers`. **Recommendation:** Combine into one `SELECT` policy (`id = (select auth.uid()) or exists (...)`) to avoid evaluating two policies per row.
- `unindexed_foreign_keys` (**INFO**, 18 findings) & `unused_index` (**INFO**, 7 findings): Informational on current low-volume dev DB.

### 4.3 Enhancements / Minor Notes
- `SettingsScreen.tsx`: Team Members section currently only exposes Activate/Deactivate (`toggleMemberActive`); there is no UI yet to edit a member's role or branch assignments even though `ManagementRepository.updateMember` supports both.
- `InventoryCalculator.ts`: `normalizeAdjustmentDelta` uses `/^-?\d+(\.\d{1,3})?$/`, which rejects leading-dot decimals like `.5` (users must type `0.5`).
- `cancel_or_refund_order`: Writes `inventory_movements.reason = 'refund'` for both `'refund'` and `'cancel'` actions (audit log records `'order.refund'` vs `'order.cancel'`).

---

## 5. Unresolved Risks

- **No end-to-end React Native UI / Detox / Playwright tests** were executed against a running Expo client; TypeScript/React Native findings are based on static code review and `tsc --noEmit` + Jest unit tests.
- **Concurrent stock/refund race conditions** (e.g., simultaneous `adjust_stock` and `create_order` on the same `(branch_id, ingredient_id)` row) were not stress-tested under concurrent sessions, though `cancel_or_refund_order` uses `SELECT ... FOR UPDATE` on `orders` and `ON CONFLICT DO UPDATE` on `stock_levels`.
- **Auth & Edge rate limiting** (e.g., brute-force or `create_business` spam for email enumeration) was not tested at the Supabase API gateway level.
