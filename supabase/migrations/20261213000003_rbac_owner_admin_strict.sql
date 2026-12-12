-- Restrict products.manage to owner and admin only (remove from manager).
-- employees.manage is already restricted to owner and admin.

delete from public.role_permissions rp
using public.roles r
where rp.role_id = r.id
  and r.business_id is null
  and r.key = 'manager'
  and rp.permission_code = 'products.manage';
