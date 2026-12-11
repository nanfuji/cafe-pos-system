# Development Roadmap

Branching: `main` (stable) <- `develop` <- `feature/*`. PRs only. No force-push.

| Phase | Scope | Exit criteria |
|---|---|---|
| 0 (now) | Audit docs; Supabase verification | Access decision; audit SQL run |
| 1 | Audit | These five docs reviewed |
| 2 Foundation | Expo+TS scaffold, lint/test/CI, env config, design system, schema v1 (tenants, members, roles, branches), RLS + pgTAP tenant-isolation tests, auth flows | Two-tenant RLS tests pass; login works on iOS/Android sim |
| 3 Core POS | Catalog/products/options, cart, pricing domain service, `create_order` RPC with idempotency, cash payment, receipts, history | Order totals unit-tested; duplicate submit proven to create one order |
| 4 Inventory | Ingredients, recipes, atomic deductions, adjustments, alerts | Deduction consistency tests; no double deduction |
| 5 Business mgmt | Employees/permissions, branches, dashboard, reports, settings | Reports match DB records |
| 6 Advanced | Offline outbox/sync, subscription limits, GCash/Maya via provider (needs approval), customers | Offline cash flow verified |
| 7 QA | Full unit/integration/E2E/security/perf passes, `KNOWN_ISSUES.md` | No open critical/high |
| 8 Production | Final audit, backups and restore drill, EAS builds, checklist | iOS+Android build, docs complete |

Free-tier monitoring checklist (maintained in `docs/RESOURCE_MONITORING.md`, Phase 2): DB size, storage, MAU, API requests, bandwidth, Edge Function invocations. Review monthly.
