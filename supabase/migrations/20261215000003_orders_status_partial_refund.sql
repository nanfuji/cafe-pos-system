-- Allow 'partial_refund' in orders_status_check for per-item refunds
alter table public.orders drop constraint if exists orders_status_check;
alter table public.orders add constraint orders_status_check
  check (status = any (array['completed'::text, 'cancelled'::text, 'refunded'::text, 'partial_refund'::text]));
