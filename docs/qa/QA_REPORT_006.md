# QA & Security Re-Test Report — QA-005 Fixes (QA_REPORT_006)

**Date:** 2026-12-12  
**Scope:** Verification of fixes in `supabase/migrations/20261212000002_qa005_fixes.sql` (applied to `luefzshanffiwmmybwhw`) and `src/screens/settings/SettingsScreen.tsx`.  
**Reviewer Mode:** Read-only audit + rolled-back DB verification (`BEGIN; ... ROLLBACK;`). No source or migration files were modified.

---

## 1. Executive Summary

- **QA-005-01 (CRITICAL — Privilege Escalation):** **VERIFIED FIXED.** `invite_member_by_email` and `update_member_role` now reject any attempt by a caller to assign a role containing permissions they lack, or to modify/deactivate a member who currently holds permissions the caller lacks. All 11 rolled-back DB re-test assertions passed.
- **QA-005-02 (MEDIUM — Hidden Modal Errors in `SettingsScreen.tsx`):** **VERIFIED FIXED (static code review).** `modalError` state is cleared on modal open/submit and rendered inside all three modals (`New Branch`, `Business Settings`, `Add Team Member`).
- **Performance Advisor (`multiple_permissive_policies` on `public.profiles`):** **VERIFIED RESOLVED.** Merging `profiles_select` and `profiles_select_coworkers` into a single `profiles_select` policy eliminated the `multiple_permissive_policies` warning.
- **Typecheck & Unit Tests:** `npm run typecheck` (`tsc --noEmit`) passed with 0 errors; `npm test` (`jest`) passed 4/4 suites, 24/24 tests.

---

## 2. Verification Results

### 2.1 Repo Checks
- `npm run typecheck`: **PASS** (`tsc --noEmit` exited 0)
- `npm test`: **PASS** (`tests/cart.test.ts`, `tests/pricing.test.ts`, `tests/inventory.test.ts`, `tests/core.test.ts` — 4 suites, 24 tests passed)

### 2.2 Rolled-Back DB Re-Tests (`execute_sql` inside `BEGIN; ... ROLLBACK;`)

| # | Test Case | Result | Observed Detail |
|---|-----------|--------|-----------------|
| 1 | `admin` cannot invite user as `owner` | PASS | `42501: permission denied: cannot assign higher privileges` |
| 2a | `admin` cannot promote self to `owner` | PASS | `42501: permission denied: cannot modify higher privileges` |
| 2b | `admin` cannot promote another member (`cashier`) to `owner` | PASS | `42501: permission denied: cannot modify higher privileges` |
| 3a | `admin` cannot deactivate an existing `owner` | PASS | `42501: permission denied: cannot modify higher privileges` |
| 3b | `admin` cannot demote an existing `owner` | PASS | `42501: permission denied: cannot modify higher privileges` |
| 4 | `admin` can still invite `cashier` & promote to `manager` | PASS | `invited cashier and promoted to manager` |
| 5 | `owner` can invite a second `owner` & promote `admin` to `owner` | PASS | `active_owners=3` |
| 6a | `owner` cannot demote the last active `owner` (L-3) | PASS | `22023: cannot remove the last active owner` |
| 6b | `owner` cannot deactivate the last active `owner` (L-3) | PASS | `22023: cannot remove the last active owner` |
| 7a | `profiles_select` (merged): `admin` sees Business A members, not Business B | PASS | `visible_a=5, sees_b=false` |
| 7b | `profiles_select` (merged): `cashier` sees only self | PASS | `visible_count=1` |

### 2.3 Code & Advisor Verification
- `src/screens/settings/SettingsScreen.tsx`: Verified `modalError` state (line 43) is set on validation/RPC failures in `handleCreateBranch`, `handleSaveTax`, and `handleInvite` (lines 98–166), cleared on `openTaxModal` and submit, and rendered via `<Banner message={modalError} tone="danger" />` inside all three modals (lines 286, 304, 327).
- `get_advisors` (`performance`): Confirmed `multiple_permissive_policies` warning on `public.profiles` is resolved (0 `WARN` lints remaining in performance advisors; only `INFO` `unindexed_foreign_keys` and `unused_index`).

---

## 3. Remaining Open Items & Unresolved Risks

- **Open Low/Info Items from `QA_REPORT_005.md`:**
  - `QA-005-03` (LOW): Email enumeration oracle in `invite_member_by_email` (`P0002: user account not found for that email`).
  - `QA-005-04` (LOW): `DashboardScreen.tsx` `getDateWindow` uses device local timezone instead of `business.timezone`, and `get_dashboard_summary` truncates `avg_order_value` via integer division.
  - `auth_leaked_password_protection` (WARN in Security Advisor): Disabled in Supabase Auth settings.
  - `SettingsScreen.tsx` UI enhancement: `Add Team Member` modal still displays `Owner` in the role chips to an `admin` (server now rejects it with `42501`, and `modalError` will surface the error, though filtering out roles the caller lacks would improve UX).
- **Unresolved Risks:**
  - No live React Native / Expo UI E2E tests were executed; `SettingsScreen.tsx` modal rendering was verified by static inspection.
  - Concurrent race conditions and API-gateway rate limiting were not stress-tested.
