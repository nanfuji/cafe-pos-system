# Changelog

## 0.1.0 (2026-12-12)
- **Phase 1:** Repository and Supabase audit; architecture, database, security, and roadmap docs.
- **Phase 2:** Multi-tenant & RBAC foundation migrations (`profiles`, `businesses`, `branches`, `roles`, `permissions`, `business_members`, `audit_logs`, RLS helpers, `create_business` RPC); Expo + TypeScript scaffold; SecureStore chunked auth; warm coffee-shop design system.
- **Phase 3:** Catalog, inventory schema, and atomic `create_order` RPC with server-side pricing, idempotency, and recipe stock deductions; responsive tablet/phone `PosScreen`, `OrdersScreen`, `ProductsScreen`.
- **Phase 4 & 5:** `adjust_stock`, `cancel_or_refund_order`, `get_dashboard_summary`, `update_business_settings`, `invite_member_by_email`, `update_member_role` RPCs; `InventoryScreen`, `DashboardScreen`, order refunds, branch/tax/team settings.
- **Phase 6:** `expo-sqlite` catalog cache and offline cash-order outbox with idempotent sync.
- **QA:** 6 QA/security audit reports (`QA_REPORT_001` to `QA_REPORT_006`); all CRITICAL, HIGH, and MEDIUM findings resolved.
