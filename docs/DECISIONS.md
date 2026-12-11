# Decisions Log

## D-001 Free-only operation (2026-12-11, approved by owner)
- Supabase Free plan only. No paid services.
- Payments: **cash** plus **manual tenders** (GCash/Maya QR owned by the shop, external card terminal). Manual tenders store a reference number, set `verification = 'manual'`, require `payments.process`, are audit-logged and reported separately. They are never labelled provider-verified.
- No payment gateway (e.g. PayMongo) is integrated, because it charges per-transaction fees. The `PaymentMethod` interface keeps a gateway pluggable later, subject to owner approval.
- Auth settings set by owner: email confirmation on, min password 8, anonymous sign-ins off. These are not independently verified (not visible via MCP).
