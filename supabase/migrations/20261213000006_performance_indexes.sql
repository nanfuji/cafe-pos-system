-- Performance optimization: cover all unindexed foreign keys + hot POS/dashboard query indexes.

-- Foundation & RBAC FK indexes
create index if not exists businesses_created_by_idx on public.businesses(created_by);
create index if not exists business_members_role_idx on public.business_members(role_id);
create index if not exists role_permissions_perm_idx on public.role_permissions(permission_code);

-- Catalog FK & query indexes
create index if not exists categories_biz_active_idx on public.categories(business_id, archived_at, sort_order);
create index if not exists products_cat_biz_idx on public.products(category_id, business_id);
create index if not exists product_costs_prod_biz_idx on public.product_costs(product_id, business_id);
create index if not exists option_groups_prod_biz_idx on public.option_groups(product_id, business_id);
create index if not exists option_choices_grp_biz_idx on public.option_choices(group_id, business_id);

-- Inventory FK & query indexes
create index if not exists recipe_items_prod_biz_idx on public.recipe_items(product_id, business_id);
create index if not exists recipe_items_ing_biz_idx on public.recipe_items(ingredient_id, business_id);
create index if not exists stock_levels_branch_biz_idx on public.stock_levels(branch_id, business_id);
create index if not exists stock_levels_ing_biz_idx on public.stock_levels(ingredient_id, business_id);
create index if not exists inventory_movements_branch_biz_idx on public.inventory_movements(branch_id, business_id);
create index if not exists inventory_movements_ing_biz_idx on public.inventory_movements(ingredient_id, business_id);

-- Orders, payments & register FK & hot query indexes
create index if not exists orders_branch_biz_idx on public.orders(branch_id, business_id);
create index if not exists orders_branch_status_created_idx on public.orders(branch_id, status, created_at desc);
create index if not exists order_items_order_biz_idx on public.order_items(order_id, business_id);
create index if not exists order_items_prod_biz_idx on public.order_items(product_id, business_id);
create index if not exists payments_order_biz_idx on public.payments(order_id, business_id);
create index if not exists payments_created_by_idx on public.payments(created_by);
create index if not exists petty_cash_branch_biz_idx on public.petty_cash_entries(branch_id, business_id);
create index if not exists petty_cash_updated_by_idx on public.petty_cash_entries(updated_by);
