# QA Report 007 — Phase 6 Offline Cache & Cash Outbox, Phase 7/8 Docs & CI

- **Date:** 2026-12-12
- **Reviewer:** Independent QA & Security Reviewer
- **Scope:**
  - Phase 6 Offline Cache & Cash Outbox:
    - `src/domain/services/OutboxPolicy.ts`
    - `src/infrastructure/storage/OfflineStore.ts`
    - `src/screens/pos/PosScreen.tsx`
    - `src/screens/orders/OrdersScreen.tsx`
    - `src/core/errors/AppError.ts`
    - `tests/outbox.test.ts`
  - Phase 7/8 Docs & CI:
    - `.github/workflows/ci.yml`
    - `README.md`
    - `docs/DEPLOYMENT.md`
    - `docs/API_DOCUMENTATION.md`
    - `docs/ENVIRONMENT_SETUP.md`
    - `docs/TESTING_STRATEGY.md`
    - `docs/RESOURCE_MONITORING.md`
    - `.env.example`, `.gitignore`, `tsconfig.json`

---

## Executive Summary

| Check | Status | Notes |
|---|---|---|
| (1) Cash-only offline queueing | **PASS** | `OutboxPolicy.canQueueOffline` allows only `'cash'`; enforced in `OfflineStore.enqueueCashOrder` and `PosScreen.submitOrder`. Electronic/manual tenders (`gcash`, `maya`, `card_external`) are never queued offline or marked paid. |
| (2) Idempotency key preservation & removal | **PASS** | `idempotencyKey` (UUIDv4) is stored as `PRIMARY KEY` in `order_outbox` and inside `payload`; `removeConfirmed` is called only after `orderRepo.createOrder(item.payload)` resolves. |
| (3) No secrets in docs, CI, or source | **PASS** | Repo-wide scan found no `service_role`, `sb_secret_`, JWTs, or DB connection strings in tracked files; `.env` is untracked and gitignored. |
| (4) `npm run typecheck` & `npm test` | **PASS** | `tsc --noEmit` exited `0`; `jest` passed 5/5 suites, 25/25 tests. |

**Remaining Issues:** 3 MEDIUM bugs/edge cases, 2 LOW bugs, and 1 ENHANCEMENT identified below. The application is **not** declared bug-free; unresolved risks remain around offline-to-online sync failure recovery and unverified device E2E execution.

---

## Verification Details

### 1. Cash-Only Offline Queueing
- [`src/domain/services/OutboxPolicy.ts`](../../src/domain/services/OutboxPolicy.ts#L9-L11): `canQueueOffline(method: PaymentMethod)` strictly returns `method === 'cash'`.
- [`src/infrastructure/storage/OfflineStore.ts`](../../src/infrastructure/storage/OfflineStore.ts#L78-L80): `enqueueCashOrder` guards with `if (!canQueueOffline(input.payment.method)) throw new Error('Only cash orders can be queued offline.');`.
- [`src/screens/pos/PosScreen.tsx`](../../src/screens/pos/PosScreen.tsx#L317-L328): In `submitOrder`, offline queueing only runs when `norm.code === 'NETWORK_ERROR' && canQueueOffline(payMethod) && activeContext`. Non-cash methods (`gcash`, `maya`, `card_external`) fall through to `setPayError(norm.userMessage)` and are never marked paid or queued.
- [`tests/outbox.test.ts`](../../tests/outbox.test.ts#L3-L10): Unit test confirms `canQueueOffline('cash') === true` and `false` for `'gcash'`, `'maya'`, `'card_external'`.

### 2. Idempotency Key Preservation & Removal
- [`src/screens/pos/PosScreen.tsx`](../../src/screens/pos/PosScreen.tsx#L251-L253): Generates a UUIDv4 `idempotencyKey` on `openCheckout()` and invalidates it on cart/discount changes (`bumpCart()`, line 191).
- [`src/infrastructure/storage/OfflineStore.ts`](../../src/infrastructure/storage/OfflineStore.ts#L82-L91): `INSERT OR IGNORE INTO order_outbox` persists `input.idempotencyKey` as `PRIMARY KEY` and stores the full `CreateOrderInput` (including `idempotencyKey`) in `payload`.
- [`src/screens/pos/PosScreen.tsx`](../../src/screens/pos/PosScreen.tsx#L114-L115) & [`src/screens/orders/OrdersScreen.tsx`](../../src/screens/orders/OrdersScreen.tsx#L57-L58): Both `syncOutbox()` and `syncPending()` call `createOrder(item.payload)` with the preserved `idempotencyKey` and invoke `offlineStore.removeConfirmed(item.idempotencyKey)` **only after** server confirmation succeeds. On error, `setStatus(..., 'failed', ...)` retains the row.

### 3. Secrets & Config Hygiene
- `grep -rnEi "(service_role|sk_live|sk_test|eyJhbGci|postgres://|postgresql://|sb_secret_)"` across the repository (excluding `node_modules`, `.git`, `.env`) returned only documentation warnings and prior QA report text.
- `git ls-files .env .env.*` returned only `.env.example`. `.gitignore` ignores `.env` and `.env.*` (except `.env.example`).

### 4. Typecheck, Tests & Docs/CI Consistency
- `npm run typecheck` (`tsc --noEmit`): exited `0`.
- `npm test` (`jest`): `5 passed, 5 total` suites; `25 passed, 25 total` tests (`outbox.test.ts`, `cart.test.ts`, `pricing.test.ts`, `core.test.ts`, `inventory.test.ts`).
- `docs/API_DOCUMENTATION.md`: All 8 documented RPC names and parameter lists match `supabase/migrations/*.sql`.
- `docs/TESTING_STRATEGY.md`: Matches `tsconfig.json` (`strict`, `noUncheckedIndexedAccess`, `noImplicitReturns`) and `tests/*.test.ts`.
- `.github/workflows/ci.yml`: Runs `npm ci`, `npm run typecheck`, `npm test` on Node 22 for `pull_request` (`main`, `develop`) and `push` (`main`, `develop`, `feature/**`).

---

## Findings

### BUG-001 (MEDIUM): Head-of-Line Blocking on Permanent Outbox Sync Failure
- **Description:** If the oldest queued offline order fails with a non-retryable server error, all subsequent valid offline orders are permanently blocked from syncing.
- **Repro Steps:**
  1. Queue Cash Order #1 offline (e.g., for Product X).
  2. While offline, Product X is deleted/disabled on the server or its price increases so cash tendered is now insufficient (`INSUFFICIENT_PAYMENT` / `NOT_FOUND` / `PERMISSION_DENIED`).
  3. Queue Cash Order #2 offline (valid product).
  4. Reconnect and tap **Sync** in `PosScreen` or **Sync Now** in `OrdersScreen`.
- **Expected:** Transient/network errors may pause sync, while non-retryable item failures should either be surfaced for manual resolution/dismissal or not permanently block newer valid orders.
- **Actual:** `syncOutbox` (`PosScreen.tsx:120`) and `syncPending` (`OrdersScreen.tsx:63`) `break` on the first error. Order #1 remains at the head of `ORDER BY created_at ASC` with `status = 'failed'`, and there is no UI to inspect failed item details or dismiss/remove a permanently failed order.
- **Root Cause:** Unconditional `break` on any error in the FIFO sync loop + absence of a failed-item inspection/dismissal action.
- **Severity:** MEDIUM
- **Affected Modules:** `src/screens/pos/PosScreen.tsx`, `src/screens/orders/OrdersScreen.tsx`, `src/infrastructure/storage/OfflineStore.ts`
- **Proposed Minimal Fix:** Continue syncing remaining items when an item fails with a non-retryable error (`!norm.retryable`), and add a per-item "Discard" / "View Error" action for `status === 'failed'` rows in `OrdersScreen`.
- **Regression Risks:** Out-of-order sync if an earlier order fails and a later one succeeds; acceptable for independent cash orders, though inventory stock order could differ slightly.
- **Required Tests:** Unit/integration test covering a failed head item followed by a succeeding item, verifying the failed item stays in `order_outbox` and the succeeding item is removed.

### BUG-002 (MEDIUM): Offline Cash Order Does Not Display Change Due to Cashier
- **Description:** When a cash order is queued offline, the payment modal closes without showing the computed change amount.
- **Repro Steps:**
  1. Go offline, add items totaling ₱150.00, open Payment modal, enter ₱200.00 cash tendered, and tap **Complete Order**.
- **Expected:** Cashier sees a confirmation/local receipt showing tendered (₱200.00) and change due (₱50.00).
- **Actual:** `PosScreen.tsx:317-325` clears the cart, closes `checkoutOpen`, and only displays the banner `'Saved locally (pending sync). Tap Sync when back online.'`.
- **Root Cause:** `setReceipt(...)` is only called on the online `createOrder` success path (line 314).
- **Severity:** MEDIUM
- **Affected Modules:** `src/screens/pos/PosScreen.tsx`
- **Proposed Minimal Fix:** Show a local offline confirmation modal or include the formatted change amount in `offlineBanner` (e.g., `Change due: ₱50.00 — Saved locally (pending sync).`).
- **Regression Risks:** Low; ensure any local confirmation clearly indicates "Pending Sync (No Server Receipt # Yet)".
- **Required Tests:** Component/manual test verifying change amount is visible after offline cash checkout.

### BUG-003 (MEDIUM): Unhandled Promise Rejections on SQLite Errors Inside `catch` Blocks
- **Description:** `offlineStore.loadCatalog` (`PosScreen.tsx:142`) and `offlineStore.enqueueCashOrder` (`PosScreen.tsx:318`) are awaited inside `catch` blocks without nested error handling.
- **Repro Steps:**
  1. Trigger `NETWORK_ERROR` during `loadCatalog` or `submitOrder`.
  2. Simulate SQLite failure (e.g., storage full, corrupted JSON in `catalog_cache`, or web/unsupported environment).
- **Expected:** Error is caught and surfaced cleanly in `errorMsg` or `payError`.
- **Actual:** `loadCatalog` or `submitOrder` throws an unhandled rejection (e.g., `SyntaxError` or SQLite error) instead of setting UI error state.
- **Root Cause:** Missing `try/catch` around `offlineStore` calls inside outer `catch` blocks.
- **Severity:** MEDIUM
- **Affected Modules:** `src/screens/pos/PosScreen.tsx`
- **Proposed Minimal Fix:** Wrap `offlineStore.loadCatalog` and `offlineStore.enqueueCashOrder` calls in `try/catch` and fall back to `setErrorMsg(norm.userMessage)` / `setPayError(...)`.
- **Regression Risks:** Minimal.
- **Required Tests:** Unit test mocking `offlineStore.enqueueCashOrder` rejection during `NETWORK_ERROR`.

### BUG-004 (LOW): Cross-Screen Sync Race & Branch Filtering Mismatch
- **Description:** `PosScreen` syncs all pending orders for `business.id` while `OrdersScreen` filters pending orders to `activeBranch.id` and iterates over React state `pendingOrders` (`OrdersScreen.tsx:41, 54`). Both screens maintain separate `syncing` booleans.
- **Repro Steps:**
  1. Queue an offline order in Branch A, switch to Branch B: `PosScreen` shows the sync button, whereas `OrdersScreen` hides the pending card.
  2. Or trigger sync in `PosScreen`, switch to `OrdersScreen`, and tap **Sync Now** concurrently.
- **Expected:** Shared sync lock/in-flight guard and consistent branch/business visibility.
- **Actual:** Concurrent `createOrder` calls can run (server idempotency prevents duplicate orders, but local `setStatus` calls can race on SQLite).
- **Root Cause:** Independent `syncing` state per screen and `OrdersScreen` iterating over stale state instead of re-reading `OfflineStore`.
- **Severity:** LOW
- **Affected Modules:** `src/screens/pos/PosScreen.tsx`, `src/screens/orders/OrdersScreen.tsx`
- **Proposed Minimal Fix:** Centralize `syncOutbox(businessId)` in a shared service/hook with an in-memory mutex, and have `OrdersScreen` read fresh rows from `OfflineStore` when syncing.
- **Regression Risks:** Low.
- **Required Tests:** Concurrency test verifying two simultaneous `syncOutbox()` calls execute only one sync pass.

### BUG-005 (LOW): Stale `offlineBanner` After Sync & Timeout Errors Not Mapped to `NETWORK_ERROR`
- **Description:**
  1. `PosScreen.syncOutbox()` does not clear `offlineBanner` after successfully syncing all pending orders.
  2. `AppError.normalizeError` (`src/core/errors/AppError.ts:66`) only maps error messages containing `'network'` or `'fetch'` to `NETWORK_ERROR`; request timeouts/aborts map to `UNKNOWN_ERROR` and do not trigger offline cash queueing.
- **Severity:** LOW
- **Affected Modules:** `src/screens/pos/PosScreen.tsx`, `src/core/errors/AppError.ts`
- **Proposed Minimal Fix:** Clear `setOfflineBanner(null)` when `syncOutbox` empties the queue; include `'timeout'` / `'timed out'` / `'aborted'` in `NETWORK_ERROR` detection if offline fallback on timeout is desired.
- **Regression Risks:** Minimal.
- **Required Tests:** Unit test in `tests/core.test.ts` for timeout error normalization.

### ENH-001 (ENHANCEMENT): Add `OfflineStore` Tests & CI Bundle/Audit Checks
- **Description:** `tests/outbox.test.ts` only tests `OutboxPolicy.canQueueOffline`. `OfflineStore` SQLite operations and `PosScreen`/`OrdersScreen` sync logic have no automated tests, and `.github/workflows/ci.yml` does not run `npx expo export` or dependency auditing.
- **Severity:** ENHANCEMENT
- **Affected Modules:** `tests/outbox.test.ts`, `.github/workflows/ci.yml`

---

## Unresolved Risks

1. **Catalog/Price/Permission Drift While Offline:** Cached catalog prices, product availability, and user permissions can change on the server while a device is offline. Because `create_order` recomputes totals server-side, a synced cash order may be rejected (`INSUFFICIENT_PAYMENT`, `NOT_FOUND`, `PERMISSION_DENIED`) and trigger BUG-001.
2. **Unencrypted Local SQLite Cache:** `cafe_pos_offline.db` stores catalog snapshots and pending order payloads in plaintext SQLite on the device (contains no auth tokens or card numbers, but does contain business menu and pending cash order data).
3. **Device E2E Not Executed:** Full offline-to-online POS flow (airplane mode checkout -> reconnect -> sync -> receipt -> stock deduction) has not been executed on an iOS/Android simulator or physical device in this review.
