# Database Design (proposed; no existing schema verified)

Conventions: `uuid` PKs (`gen_random_uuid()`), `timestamptz` timestamps, money as `numeric(12,2)` (or integer centavos), `deleted_at`/`archived_at` for soft delete, `created_at`/`updated_at`, and `CHECK` constraints on quantities and amounts. Every tenant table has `business_id`, indexed. Migrations live in `supabase/migrations/`. RLS is enabled on every table in `public`.

| Domain | Tables |
|---|---|
| Identity | `profiles` (1:1 `auth.users`), `businesses`, `business_members`, `roles`, `permissions`, `role_permissions` |
| Org | `branches`, `business_settings` (tax, service charge, timezone, currency) |
| Catalog | `categories`, `products`, `product_variants`, `option_groups`, `option_choices` (size/sugar/ice/hot-iced), `product_addons`, `product_audit` via `audit_logs` |
| Inventory | `ingredient_categories`, `ingredients`, `recipes`, `recipe_items`, `stock_levels(branch_id, ingredient_id)`, `inventory_movements` (append-only), `suppliers`, `purchase_orders`, `purchase_order_items` |
| Sales | `orders`, `order_items` (snapshot of name/price/options, so archived products stay readable), `order_item_options`, `payments`, `refunds`, `receipts`, `discounts`, `taxes`, `customers` |
| Platform | `audit_logs` (append-only, no UPDATE/DELETE policy), `subscription_plans`, `subscriptions`, `plan_limits` |

## Key constraints
- `orders UNIQUE(business_id, idempotency_key)`; `payments UNIQUE(provider, provider_reference)`.
- `inventory_movements` carries `(order_id, ingredient_id, reason)` unique for `sale` deductions, which prevents double deduction.
- `stock_levels.quantity` updates only through RPCs. Direct client writes are denied by RLS.
- Receipt numbers are sequential per branch. This is a BIR-readiness hook only, with no compliance claim.

## Indexes
`(business_id, created_at desc)` on orders/payments/movements; `(branch_id, status)` on orders; trigram or `lower(name)` index for product search; FK indexes everywhere.

## RLS summary
Read: member of the row's business (and assigned branch for branch-scoped data). Write: `has_permission(...)`. Sensitive tables (orders, payments, stock, audit) are written by RPC only. `profiles`: self-read, plus same-business read by managers. Storage buckets are pathed `business_id/...` with matching policies.

## Free-tier note
The Free plan has a 500 MB DB limit, 1 GB storage, 50k MAU, and projects pause after inactivity. These figures must be re-verified against current Supabase docs before launch (my network check was limited). Log retention is limited, so `audit_logs` should be kept compact.
