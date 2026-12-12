# Testing Strategy

## 1. Unit Tests (`npm test`)
- `tests/pricing.test.ts`: Integer centavos math, inclusive/exclusive VAT, service charge, discounts, half-up rounding, safe-integer bounds, cash change.
- `tests/cart.test.ts`: Cart line merging, required/single-select option enforcement, PHP formatting.
- `tests/core.test.ts`: Error normalization (no DB detail leaks, JWT/Auth mappings) and strict decimal currency parsing (`parsePesoToCentavos`).
- `tests/inventory.test.ts`: Stock status classification (`ok`/`low`/`out`) and adjustment delta sign validation.
- `tests/outbox.test.ts`: Offline queue eligibility (cash only; electronic tenders rejected).

## 2. Type Safety (`npm run typecheck`)
- `tsc --noEmit` with `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitReturns: true`.

## 3. Database & RLS Security Verification
- Executed via rolled-back transactions (`BEGIN; ... ROLLBACK;`) in `docs/qa/QA_REPORT_001.md` through `QA_REPORT_006.md`:
  - Cross-tenant isolation across all tables
  - Privilege escalation prevention (cashier/admin/outsider)
  - Idempotency replay & atomic rollback on payment failure
  - Advisor checks (`get_advisors` security & performance)

## 4. Mobile E2E (Pre-Release)
- Test full sign-in -> catalog -> customize -> cash/manual payment -> receipt -> inventory deduction -> refund -> dashboard flow on iOS and Android simulators/devices.
