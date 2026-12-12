# Deployment, Backups & Recovery

## Building for iOS & Android (Expo EAS)
1. Install EAS CLI (`npm install -g eas-cli`) and run `eas login`.
2. Configure `eas.json` (`development`, `preview`, `production` profiles).
3. Store `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` in EAS Environment Variables (never commit `.env` or `service_role` keys).
4. Build:
   - Android: `eas build --platform android --profile production`
   - iOS: `eas build --platform ios --profile production`

## Database Migrations
- All schema changes live in `supabase/migrations/` in chronological order.
- Never apply undocumented ad-hoc SQL directly to production.

## Backups & Recovery (Supabase Free Plan)
The Supabase Free plan does **not** include automated daily backups or Point-in-Time Recovery (PITR). To protect business data:
1. **Scheduled Logical Backups:** Run `pg_dump` weekly (or daily for active shops) from a secure CI/admin environment using the connection string stored in a secret manager:
   ```zsh
   pg_dump "$SUPABASE_DB_URL" --schema=public --no-owner --format=custom -f "backup_$(date +%F).dump"
   ```
2. **Migration Backups:** Keep all `supabase/migrations/*.sql` files in Git (`main` branch).
3. **Restore Drill:** Periodically restore a `.dump` into a staging project with `pg_restore --clean --if-exists` and verify order totals and stock levels match.
4. **Inactivity Pause Prevention:** Supabase Free pauses projects after ~7 days of inactivity. Resume from the dashboard if paused during development.
