# Supabase Free Plan Resource Monitoring Checklist

Review monthly in **Supabase Dashboard -> Project Settings -> Usage** and **Database -> Advisors**:

| Resource | Free Plan Limit (verify current docs) | How We Stay Under Limit | Check |
|---|---|---|---|
| Database size | 500 MB | Integer centavos, compact `audit_logs`, no large blobs in DB | [ ] |
| File storage | 1 GB | Compress product images (~800px WebP/JPEG) client-side before upload | [ ] |
| Monthly Active Users | 50,000 MAU | Staff/owner accounts only (no unnecessary customer signups) | [ ] |
| API requests & bandwidth | Fair-use / 5 GB egress | Batched catalog reads, `expo-sqlite` local cache, no polling | [ ] |
| Edge Functions | 500k invocations/mo | Business logic runs in PostgreSQL RPCs; 0 Edge Functions used | [ ] |
| Security & Performance Advisors | 0 CRITICAL/HIGH | Run `get_advisors` after every migration | [ ] |
