# API & RPC Documentation

All sensitive business writes execute inside `SECURITY DEFINER` PostgreSQL RPCs with `SET search_path = ''`, explicit permission checks, and `REVOKE ALL FROM PUBLIC, anon`.

| RPC | Permission Required | Purpose |
|---|---|---|
| `create_business(p_name, p_business_type)` | Authenticated (non-anonymous) | Creates business, `Main Branch`, and `owner` membership (max 5 active businesses/user). |
| `create_order(p_branch, p_idempotency_key, p_items, p_payment, p_discount_bps, p_notes)` | `orders.create`, `payments.process`, branch access | Recomputes prices/tax/service charge from DB, validates options, records order + payment, deducts recipe stock atomically. Idempotent per `(business_id, idempotency_key)`. |
| `adjust_stock(p_branch, p_ingredient, p_delta, p_reason, p_note)` | `inventory.manage`, branch access | Restock (`>0`), waste (`<0`), or adjustment (`!=0`) with movement & audit rows. |
| `cancel_or_refund_order(p_order, p_action, p_reason)` | `orders.manage`, branch access | Marks completed order `cancelled`/`refunded`, restores recipe stock, writes audit log. |
| `get_dashboard_summary(p_branch, p_start, p_end)` | `reports.view`, branch access | Returns net sales, order count, average ticket, payment breakdown, top 5 products, and low-stock count. |
| `update_business_settings(p_business, p_tax_bps, p_tax_inclusive, p_service_charge_bps, p_currency, p_timezone)` | `business.manage` | Updates tax, service charge, currency, timezone with audit log. |
| `invite_member_by_email(p_business, p_email, p_role_id, p_branch_ids)` | `employees.manage` (+ no privilege escalation) | Links existing user account to business with role and branch scope. |
| `update_member_role(p_business, p_member_id, p_role_id, p_branch_ids, p_is_active)` | `employees.manage` (+ no privilege escalation) | Updates member role/branches/active status; blocks demoting/deactivating the last active owner. |
