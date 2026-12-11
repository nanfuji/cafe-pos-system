# QA & Security Review Report 004 — Expo Mobile App Scaffold

- **Target:** `/Users/adnan/Documents/cafe-pos/repo` (branch `feature/expo-app`)
- **Reviewer:** Independent QA & Security Reviewer
- **Date:** 2026-12-11
- **Scope:** Expo mobile app scaffold, domain/infrastructure/UI code, secrets & config hygiene, SecureStore adapter, auth & multi-tenancy, POS & idempotency, error handling & logging, typecheck & unit tests.

---

## 1. Executive Summary & Check Results

| Check | Status | Notes |
| --- | --- | --- |
| `npm run typecheck` (`tsc --noEmit`) | PASS | 0 errors |
| `npm test` (`jest`) | PASS | 3 suites, 19 tests passed (`core.test.ts`, `pricing.test.ts`, `cart.test.ts`) |
| Secrets & config hygiene | PASS (with 1 Enhancement) | No `service_role` or private keys committed or referenced in code; `.env` is untracked and gitignored |
| SecureStore chunked adapter | 3 Findings (2 MEDIUM, 1 LOW) | UTF-16 vs UTF-8 byte-limit mismatch; non-atomic `setItem` deletes old session before writing; corrupt-chunk cleanup |
| Auth & multi-tenancy | 4 Findings (1 HIGH, 1 MEDIUM, 2 LOW) | Cart/POS state persists across business/branch switch; `BusinessSetupScreen` flashes during sign-in context load; unhandled `signOut` rejection; `OrdersScreen` stuck loading when `activeBranch === null` |
| POS & idempotency | 4 Findings (2 MEDIUM, 2 LOW) | `parseFloat` accepts malformed/overflowing cash tendered; Payment/Product modals lack `KeyboardAvoidingView`/`ScrollView`; receipt modal omits `serviceCharge`; client doesn't cap manual reference to 64 chars |
| Error handling & logging | 3 Findings (1 MEDIUM, 2 LOW) | `normalizeError` misses Supabase Auth/PostgREST JWT errors; `logger` redaction only checks exact key names and logs raw `err.message` |

No `CRITICAL` vulnerabilities were found in the reviewed client code, and server-side RBAC/RLS enforcement (`create_order`, `discounts.apply`, `products.manage`) remains intact. However, **1 HIGH** and **6 MEDIUM** issues should be addressed before production release.

---

## 2. Detailed Findings

### [HIGH-001] POS cart and checkout state are not reset on business or branch switch

- **Severity:** HIGH
- **Affected Modules:** `src/screens/pos/PosScreen.tsx` (`L54-L69`, `L87-L104`), `src/modules/authentication/AuthContext.tsx` (`L144-L148`)
- **Description:**
  `PosScreen` stays mounted inside `BottomTabNavigator` when the user switches businesses or branches in `SettingsScreen`. `cart` is memoized only on `[taxBasisPoints, taxInclusive, serviceChargeBasisPoints]` (`PosScreen.tsx:54-66`).
  1. If Business B has the same tax/service-charge settings as Business A (e.g., both 0% / inclusive / 0%), or when switching from Branch 1 to Branch 2 within the same business, `cart` is **not** recreated and retains items, `discountBps`, `idempotencyKey`, and `receipt` from the previous business/branch.
  2. Conversely, if Business B has different tax settings, `cart` is silently replaced with an empty `CartService`, while `discountBps`, `idempotencyKey`, `checkoutOpen`, and `customizing` remain stale in React state.
- **Repro Steps:**
  1. Sign in as a user with access to Business A (Branch 1, 0% tax) and Business B (0% tax) or Branch 2.
  2. On `PosScreen`, add an item to the cart.
  3. Navigate to `Settings`, switch to Business B (or Branch 2), and return to `POS`.
- **Expected:** Switching business or branch clears the active cart, discount, idempotency key, and open modals so orders cannot be submitted against the wrong tenant/branch.
- **Actual:** Business A's cart items (and `discountBps`/`idempotencyKey`) remain active under Business B / Branch 2. Submitting against Branch 2 records the order under the new branch unintentionally; submitting against Business B fails with `NOT_FOUND` on `product_id`.
- **Root Cause:** `PosScreen` does not reset cart/checkout state when `activeContext.business.id` or `activeBranch.id` changes.
- **Proposed Minimal Fix:**
  Add a `useEffect` in `PosScreen.tsx` keyed on `activeContext?.business.id` and `activeBranch?.id` (or pass `key={`${activeContext.business.id}:${activeBranch?.id ?? 'none'}`}` to `Tab.Navigator` in `App.tsx`) to call `cart.clear()`, reset `discountBps(0)`, `idempotencyKey(null)`, `checkoutOpen(false)`, `cartOpen(false)`, `customizing(null)`, `receipt(null)`, and bump `cartTick`.
- **Regression Risks:** Low; only resets POS draft state on explicit tenant/branch switch.
- **Required Tests:** Component/integration test verifying cart, discount, and idempotency key are cleared when `selectBusiness` or `selectBranch` is called.

---

### [MEDIUM-001] `SecureStore` chunked adapter slices by UTF-16 code units instead of UTF-8 bytes

- **Severity:** MEDIUM
- **Affected Modules:** `src/infrastructure/supabase/client.ts` (`L6`, `L30-L41`)
- **Description:**
  `expo-secure-store` enforces a 2048-byte UTF-8 limit per item on iOS/Android. `secureStoreAdapter.setItem` uses `CHUNK_SIZE = 1800` and slices `value` by `value.length` (UTF-16 code units). Supabase session JSON includes `user.user_metadata` (e.g., `full_name` from `signUp`). If `full_name` or other metadata contains multi-byte UTF-8 characters (accented characters, CJK, emoji — 2 to 4 bytes each), a 1800-character chunk can exceed 2048 UTF-8 bytes and cause `SecureStore.setItemAsync` to fail.
- **Repro Steps:**
  1. Sign up with a `full_name` containing multi-byte UTF-8 characters (e.g., 200+ emoji or CJK characters) so the serialized session exceeds 1800 characters and a chunk exceeds 2048 UTF-8 bytes.
  2. Call `setItem` via Supabase session persistence.
- **Expected:** Session chunks are each `<= 2048` UTF-8 bytes and persist cleanly.
- **Actual:** `SecureStore.setItemAsync` throws a size-limit error on iOS/Android, failing to persist the session.
- **Root Cause:** `value.slice(...)` and `CHUNK_SIZE = 1800` measure UTF-16 `.length` rather than UTF-8 byte length.
- **Proposed Minimal Fix:**
  Either reduce `CHUNK_SIZE` to `500` characters (worst-case 4 bytes/char = 2000 bytes, safe under 2048) or chunk using `TextEncoder` byte-length checks.
- **Regression Risks:** Low; existing sessions written with 1800-char chunks remain readable by `getItem` as long as `${key}_chunks` is used.
- **Required Tests:** Unit test with a mocked `expo-secure-store` enforcing `Buffer.byteLength(val, 'utf8') <= 2048` and a session payload containing multi-byte UTF-8 characters.

---

### [MEDIUM-002] `SecureStore` `setItem` deletes existing session before writing new chunks (non-atomic)

- **Severity:** MEDIUM
- **Affected Modules:** `src/infrastructure/supabase/client.ts` (`L30-L41`)
- **Description:**
  `setItem` calls `await secureStoreAdapter.removeItem(key)` on line 31 *before* writing the new chunks. If the app crashes, is background-killed, or `SecureStore.setItemAsync` fails mid-loop (e.g., on chunk 1 of 2), the prior valid session is already deleted, `${key}_chunks` is not yet written, and `${key}_chunk_0` is left orphaned in SecureStore.
- **Repro Steps:**
  1. Persist an initial valid session.
  2. Trigger a token refresh (`setItem`) where `SecureStore.setItemAsync` fails on `${key}_chunk_1`.
  3. Call `getItem(key)` or `removeItem(key)`.
- **Expected:** Existing session is not wiped prior to writing new chunks, and failed writes do not leave untrackable orphaned chunks.
- **Actual:** Previous session is lost and `${key}_chunk_0` is orphaned without `${key}_chunks`.
- **Root Cause:** Eager `removeItem(key)` at the start of `setItem`.
- **Proposed Minimal Fix:**
  Read the previous `_chunks` count first, write the new chunks (`0..newCount-1`) and `${key}_chunks` (or single `key`), then delete any leftover excess chunks (`newCount..oldCount-1`) and stale `key` / `_chunks`.
- **Regression Risks:** Low; ensure single-item writes delete `${key}_chunks` and any prior chunks after writing `key`.
- **Required Tests:** Unit test simulating `setItemAsync` failure on chunk 1 and verifying old session or cleanup behavior.

---

### [MEDIUM-003] `BusinessSetupScreen` flashes briefly during sign-in while `refreshContexts()` is in flight

- **Severity:** MEDIUM
- **Affected Modules:** `src/modules/authentication/AuthContext.tsx` (`L69-L78`), `App.tsx` (`L19-L36`)
- **Description:**
  In `AuthContext.tsx:69-72`, `onAuthStateChange` synchronously calls `setSession(s)` and fires `void refreshContexts()` asynchronously without setting a loading flag. In `App.tsx:21-35`, `RootNavigator` checks `if (loading)` -> `if (!session)` -> `if (!activeContext) return <BusinessSetupScreen />`. Because `loading` is already `false`, `session` becomes non-null before `contexts` has finished loading, causing `BusinessSetupScreen` to flash on screen for existing business members right after signing in.
- **Repro Steps:**
  1. Sign in as an existing user who already belongs to a business.
  2. Observe `RootNavigator` between `onAuthStateChange` firing and `loadMemberContexts()` resolving.
- **Expected:** Loading indicator is shown until `loadMemberContexts()` completes for the new session.
- **Actual:** `BusinessSetupScreen` renders briefly until `refreshContexts()` updates `contexts`.
- **Root Cause:** `onAuthStateChange` sets `session` without tracking context-loading state.
- **Proposed Minimal Fix:**
  Track `contextsLoading` (or set `loading(true)` when `onAuthStateChange` receives a new session, awaiting `refreshContexts()` in a `try/finally` that sets `loading(false)`).
- **Regression Risks:** Low; ensure `loading` is always reset in `finally` even if `refreshContexts` fails.
- **Required Tests:** Unit test for `AuthProvider` verifying `loading` remains `true` (or `contextsLoading` is `true`) until `loadMemberContexts` resolves after `onAuthStateChange`.

---

### [MEDIUM-004] `PosScreen` and `ProductsScreen` money input uses `Number.parseFloat`, accepting malformed strings and unsafe integers

- **Severity:** MEDIUM
- **Affected Modules:** `src/screens/pos/PosScreen.tsx` (`L195-L208`, `L214-L217`), `src/screens/products/ProductsScreen.tsx` (`L51-L59`, `L78`)
- **Description:**
  1. `PosScreen.tsx:196`: `Number.parseFloat(tenderedInput)` accepts trailing garbage (e.g., `"100abc"` -> `100`) and scientific notation (e.g., `"1e20"`). For `"1e20"`, `Math.round(1e20 * 100)` exceeds `Number.MAX_SAFE_INTEGER`, causing `CashPayment.change` (`assertCentavos`) to throw `RangeError`. `computedChange` catches the error and returns `null`, displaying `"Change: Insufficient"` and `"Cash tendered is less than the order total."` even though the number was invalid/overflowing.
  2. `ProductsScreen.tsx:51,78`: Same `Number.parseFloat(priceInput)` issue when creating a product; an invalid/huge number can pass `Number.isFinite(parsedPrice) && parsedPrice >= 0` and overflow `bigint` or `MAX_SAFE_INTEGER` when multiplied by `100`.
- **Repro Steps:**
  1. Open Cash checkout in `PosScreen` and enter `1e20` or `100..50` into `Cash Tendered`.
  2. Observe `Change: Insufficient` and misleading error `"Cash tendered is less than the order total."`
- **Expected:** Strict decimal currency validation (e.g., `/^\d+(\.\d{1,2})?$/`) with a clear invalid-amount message and bounded maximum.
- **Actual:** `parseFloat` partially parses malformed strings and misreports overflow as `"Insufficient"`.
- **Root Cause:** Permissive `Number.parseFloat` without regex/safe-integer validation.
- **Proposed Minimal Fix:**
  Add a shared `parsePesoToCentavos(input: string): Centavos | null` helper validating `/^\d{1,9}(\.\d{1,2})?$/` and `Number.isSafeInteger`. Use it in both `PosScreen` and `ProductsScreen`.
- **Regression Risks:** Low; may reject inputs with >2 decimal places (which is desirable for centavos).
- **Required Tests:** Unit tests for `parsePesoToCentavos` covering `"120.50"`, `"100abc"`, `"1e20"`, `"-5"`, `""`, `"12.345"`.

---

### [MEDIUM-005] Payment and New Product modals lack `KeyboardAvoidingView` and `ScrollView` on small screens

- **Severity:** MEDIUM
- **Affected Modules:** `src/screens/pos/PosScreen.tsx` (`L525-L607`), `src/screens/products/ProductsScreen.tsx` (`L141-L176`)
- **Description:**
  Unlike `LoginScreen` (which wraps content in `KeyboardAvoidingView` + `ScrollView`), the Payment modal (`checkoutOpen` in `PosScreen.tsx:525`) and New Product modal (`addOpen` in `ProductsScreen.tsx:141`) render their `TextField`s and action buttons inside a static centered `View` (`styles.backdrop`). On smaller phones, the soft keyboard overlaps the input fields, computed change text, and `Cancel` / `Complete Order` (`Save`) buttons.
- **Repro Steps:**
  1. On a phone-sized viewport, open Checkout (`GCash` or `Cash`) or `New Product`.
  2. Focus the `Reference Number` / `Cash Tendered` / `Category` input.
- **Expected:** Modal content shifts or scrolls so inputs and submit buttons remain reachable above the keyboard.
- **Actual:** Soft keyboard obscures the lower portion of the modal.
- **Root Cause:** Missing `KeyboardAvoidingView` and `ScrollView` inside the modal backdrop.
- **Proposed Minimal Fix:**
  Wrap `modalCard` in `KeyboardAvoidingView` (`behavior={Platform.OS === 'ios' ? 'padding' : undefined}`) and wrap the form body in `ScrollView` with `keyboardShouldPersistTaps="handled"`.
- **Regression Risks:** Very low.
- **Required Tests:** Manual/Playwright or RN testing-library verification on small phone viewport (`375x667`).

---

### [MEDIUM-006] `normalizeError` does not map Supabase Auth / PostgREST JWT errors (`PGRST301`, email confirmation, existing user)

- **Severity:** MEDIUM
- **Affected Modules:** `src/core/errors/AppError.ts` (`L24-L60`)
- **Description:**
  `normalizeError` only checks `PG_CODE_MAP` (Postgres SQLSTATE codes), `'invalid login credentials'`, and `'network'`/`'fetch'`.
  - If a session expires and PostgREST returns `PGRST301` (`JWT expired`), it maps to `UNKNOWN_ERROR` (`"Something went wrong. Please try again."`) instead of `AUTH_REQUIRED`.
  - If `signIn` fails with `"Email not confirmed"` or `signUp` fails with `"User already registered"` or weak password errors from Supabase Auth, it maps to `UNKNOWN_ERROR` instead of an actionable `AppError`.
- **Repro Steps:**
  1. Call `normalizeError({ code: 'PGRST301', message: 'JWT expired' })` or `normalizeError({ message: 'Email not confirmed' })`.
- **Expected:** Mapped to `AUTH_REQUIRED` or `VALIDATION_ERROR` with a clear user-facing message.
- **Actual:** Returns `UNKNOWN_ERROR` with `"Something went wrong. Please try again."`.
- **Root Cause:** `PG_CODE_MAP` and message checks only cover Postgres RPC errors and `invalid login credentials`.
- **Proposed Minimal Fix:**
  Add `PGRST301` to `PG_CODE_MAP` (`AUTH_REQUIRED`), and add safe message checks for `'jwt expired'`, `'email not confirmed'`, and `'already registered'`.
- **Regression Risks:** Low; ensure no raw Supabase/DB internals are interpolated into `userMessage`.
- **Required Tests:** Unit tests in `tests/core.test.ts` for `PGRST301`, `JWT expired`, `Email not confirmed`, and `User already registered`.

---

### [LOW-001] Unhandled promise rejection on `signOut` in `SettingsScreen` and `BusinessSetupScreen`

- **Severity:** LOW
- **Affected Modules:** `src/screens/settings/SettingsScreen.tsx` (`L64`), `src/screens/auth/BusinessSetupScreen.tsx` (`L48`), `src/modules/authentication/AuthContext.tsx` (`L117-L119`)
- **Description:**
  `Button` receives `onPress={signOut}` directly without `try/catch`. If `db.auth.signOut()` fails (e.g., offline), `AuthContext.signOut` rejects with `AppError`, causing an unhandled promise rejection and leaving the user signed in.
- **Proposed Minimal Fix:**
  In `SupabaseAuthRepository.signOut()`, fall back to `this.db.auth.signOut({ scope: 'local' })` if global sign-out fails, or catch/log in `AuthContext.signOut`.
- **Regression Risks:** Low.
- **Required Tests:** Unit test for `signOut` when network fails.

---

### [LOW-002] `OrdersScreen` stays in infinite loading state when `activeBranch` is `null`

- **Severity:** LOW
- **Affected Modules:** `src/screens/orders/OrdersScreen.tsx` (`L16`, `L19-L21`)
- **Description:**
  `loading` initializes to `true`. If `activeBranch` is `null` (e.g., user's business has no active branches), `loadOrders` returns early on line 20 without setting `setLoading(false)`, leaving `"Loading orders..."` displayed indefinitely.
- **Proposed Minimal Fix:**
  Set `setLoading(false)` before `return` when `!activeBranch`.
- **Regression Risks:** None.
- **Required Tests:** Component test with `activeBranch = null`.

---

### [LOW-003] Receipt modal omits `Service Charge` and `duplicate` indicator

- **Severity:** LOW
- **Affected Modules:** `src/screens/pos/PosScreen.tsx` (`L614-L628`)
- **Description:**
  The `PosScreen` cart totals box displays `Service Charge` (`L333-L335`), and `OrderReceipt` includes `serviceCharge` and `duplicate`, but the Receipt modal (`L614-L628`) omits `Service Charge` (making `Subtotal - Discount + VAT != Total` when service charge > 0).
- **Proposed Minimal Fix:**
  Render `{receipt.serviceCharge > 0 ? <Row label="Service Charge" value={formatCentavos(receipt.serviceCharge, currency)} /> : null}` in the Receipt modal.
- **Regression Risks:** None.
- **Required Tests:** Visual/component check with `serviceChargeBasisPoints > 0`.

---

### [LOW-004] Manual payment reference length (`<= 64`) not enforced on client

- **Severity:** LOW
- **Affected Modules:** `src/screens/pos/PosScreen.tsx` (`L218-L221`, `L581-L586`)
- **Description:**
  Server `create_order` enforces `char_length(v_ref) <= 64` (`22023`). Client only checks `!refInput.trim()`, so >64-character references fail on the server with generic `"Please check your input and try again."`.
- **Proposed Minimal Fix:**
  Add `maxLength={64}` to the Reference Number `TextField` and check `refInput.trim().length > 64` in `submitOrder`.
- **Regression Risks:** None.
- **Required Tests:** Unit/component test for >64 char reference validation.

---

### [LOW-005] `PosScreen` `FlatList` stretches last-row cards; `cartOpen` modal persists across orientation change

- **Severity:** LOW
- **Affected Modules:** `src/screens/pos/PosScreen.tsx` (`L401-L432`, `L448`, `L691-L692`)
- **Description:**
  1. `productCard` uses `flex: 1` inside `FlatList` with `numColumns={2|3}`. When the last row has fewer items than `numColumns`, cards stretch wider than the grid columns.
  2. If `cartOpen` is `true` on a phone and the device rotates to tablet width (`isTablet` becomes `true`), the phone cart `Modal` remains open.
- **Proposed Minimal Fix:**
  1. Compute card width or render invisible spacer items / `maxWidth` matching column count.
  2. Close `cartOpen` in a `useEffect` when `isTablet` becomes `true`.
- **Regression Risks:** Low.
- **Required Tests:** Responsive layout test on 2-col and 3-col grids.

---

### [LOW-006] `SecureStore` `getItem` / `removeItem` edge cases on corrupt chunk metadata

- **Severity:** LOW
- **Affected Modules:** `src/infrastructure/supabase/client.ts` (`L13-L28`, `L43-L55`)
- **Description:**
  - `Number.parseInt("3abc", 10)` returns `3` rather than rejecting non-numeric strings.
  - When `getItem` encounters a missing chunk (`part === null`) or invalid count, it returns `null` without cleaning up orphaned chunks.
  - `SecureStore` exceptions (e.g., locked Keychain/Keystore) are not caught.
- **Proposed Minimal Fix:**
  Validate `countRaw` with `/^\d+$/` and clean up corrupt chunk keys on invalid state.
- **Regression Risks:** Low.
- **Required Tests:** Unit tests for corrupt `_chunks` value and missing `_chunk_1`.

---

### [LOW-007] `logger.ts` redaction only matches exact keys and logs raw `err.message`; `logger` is largely unused

- **Severity:** LOW
- **Affected Modules:** `src/core/logging/logger.ts` (`L1-L22`, `L33-L38`)
- **Description:**
  `SENSITIVE_KEYS.has(k.toLowerCase())` only redacts exact key matches (e.g., `service_role_key`, `authToken`, `client_secret` would not be redacted). Also, `logger.error` logs raw `err.message` in production without redaction, and `logger` is only used in `AuthRepository.signIn`.
- **Proposed Minimal Fix:**
  Check substring matches against sensitive terms (`token`, `secret`, `password`, `key`, `authorization`, `cookie`) and avoid logging raw `err.message` in production unless sanitized.
- **Regression Risks:** Low.
- **Required Tests:** Unit test for `redact` with nested/compound key names.

---

### [LOW-008] `ProductsScreen` hardcodes `"Price (PHP)"` label regardless of business currency

- **Severity:** LOW
- **Affected Modules:** `src/screens/products/ProductsScreen.tsx` (`L153`)
- **Description:**
  Line 153 renders `label="Price (PHP)"` instead of `label={`Price (${currency})`}`.
- **Proposed Minimal Fix:**
  Use `label={`Price (${currency})`}`.
- **Regression Risks:** None.
- **Required Tests:** Snapshot/component check with non-PHP currency.

---

### [ENHANCEMENT-001] Validate Supabase URL format and placeholder anon key in `env.ts`; avoid duplicate startup `loadMemberContexts()`

- **Severity:** ENHANCEMENT
- **Affected Modules:** `src/core/config/env.ts` (`L6-L17`), `src/modules/authentication/AuthContext.tsx` (`L54-L84`)
- **Description:**
  1. `getEnvConfig()` could validate that `supabaseUrl` starts with `https://` and `supabaseAnonKey !== 'your-publishable-or-anon-key'` to fail fast on misconfigured `.env`.
  2. `AuthContext` calls `loadMemberContexts()` from both `getSession()` and `onAuthStateChange` (`INITIAL_SESSION`), causing a duplicate network round-trip on app launch.
- **Proposed Minimal Fix:**
  Add URL/placeholder check in `env.ts` and deduplicate `INITIAL_SESSION` handling in `AuthContext.tsx`.

---

## 3. Unresolved Risks

- **No runtime/device E2E execution:** Expo app screens, `expo-secure-store` native Keychain/Keystore behavior, `expo-crypto` UUID generation, and React Navigation transitions were reviewed statically; `jest` currently covers only `domain/` (`pricing.ts`, `CartService.ts`) and `AppError.ts` (19 tests).
- **No automated component/UI tests:** `PosScreen`, `AuthContext`, `AuthRepository`, `OrderRepository`, `CatalogRepository`, and `secureStoreAdapter` have no automated unit or integration tests yet.
- **Offline/network-flaky POS flows:** App has no offline queue or retry UI for `fetchCatalog` / `fetchRecentOrders` beyond manual Refresh, and `signOut` while offline was not tested on device.
- **Application cannot be declared bug-free:** Only the areas inspected above were verified against the current commit on `feature/expo-app`.
