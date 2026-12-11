# Architecture (proposed)

## Stack (new; repo is empty)
- Expo (managed workflow) + React Native + TypeScript (strict) for iOS/Android, with tablet layouts.
- Supabase: Postgres, Auth, Storage, and Edge Functions only where needed (payment webhooks/verification).
- Local persistence: `expo-sqlite` for the offline catalog cache and outbox. `expo-secure-store` for session tokens.
- Tests: Jest + React Native Testing Library, pgTAP/SQL tests for RLS, Maestro for E2E.
- Tooling: ESLint, Prettier, GitHub Actions (lint, typecheck, test, migration check).

## Layering (dependency rule: UI -> modules -> domain <- infrastructure)
```
src/
  app/ navigation/ screens/ components/ theme/   # UI only
  modules/<feature>/                              # feature hooks + view-models
  domain/ entities/ interfaces/ services/         # pure TS: pricing, tax, change, order totals
  infrastructure/ supabase/ repositories/ api/ storage/   # implements domain interfaces
  core/ errors/ logging/ security/ config/        # cross-cutting
tests/
supabase/migrations/  supabase/functions/  supabase/tests/
```
- Domain services (e.g. `PricingService`, `TaxCalculator`) are pure and constructor-injected with repository interfaces. Components never calculate money.
- The client's computed totals are for display only. **The server recomputes** price, discounts, and tax inside the order RPC from DB prices.

## Multi-tenancy
- `businesses` -> `branches`. `business_members(user_id, business_id, role, branch_ids)` is the root of authorization.
- Every tenant table carries `business_id` (and `branch_id` where relevant).
- RLS uses `SECURITY DEFINER` helper functions (`is_member(business_id)`, `has_permission(business_id, branch_id, perm)`) in a non-exposed schema.
- Roles are data (`roles`, `permissions`, `role_permissions`), so they are configurable per business.

## Critical flows (server-side, atomic)
- `create_order(idempotency_key, branch_id, items, payment)` is a Postgres function (RPC). It runs one transaction: it validates, prices from DB, inserts the order and items, records the payment, deducts stock via recipes, and writes `inventory_movements` and audit rows.
  A unique `(business_id, idempotency_key)` constraint prevents duplicates.
- Electronic payments stay `pending` until a provider webhook/verification (Edge Function holding secrets) confirms them. The client can never set `paid`.
- Refunds and cancellations are RPCs with permission checks and audit.

## Offline
Cached catalog + local drafts + an outbox of idempotent `create_order` calls.
Sync states: `local` -> `syncing` -> `synced` -> `confirmed`.
Only cash orders are queued offline. Electronic payments require connectivity. Stock conflicts are resolved server-side, so stock may go negative and is flagged for review rather than silently rejected.

## Free-tier design
Few round-trips (RPCs and batched reads), no polling (refetch on focus or manual refresh; Realtime is optional), cached catalog, client-side image compression (about 800px WebP/JPEG) before upload, and no triggers except audit/timestamp.
