# Security Audit (Phase 1)

## Repository
| # | Finding | Severity | Status |
|---|---|---|---|
| R1 | No secrets in the repo (2 files, 1 commit) | – | OK |
| R2 | `.gitignore` lacks mobile signing/build patterns | LOW | Fix in Phase 2 |
| R3 | No CI, secret scanning, or branch protection | MEDIUM | Recommend enabling GitHub secret scanning + protecting `main` |

## Supabase (`luefzshanffiwmmybwhw`)
| # | Finding | Status |
|---|---|---|
| S1 | REST API returns 401 without an API key | Verified |
| S2 | The project URL and project ref are not secrets (client-visible by design) | OK |

### Open verification items (need credentials; NOT assumed safe)
1. Tables in `public` and whether RLS is enabled on each (`select relname, relrowsecurity from pg_class ...`).
2. Policies (look for `using (true)`, missing `with check`, policies for `anon`).
3. Functions that are `SECURITY DEFINER` without a fixed `search_path`; EXECUTE grants to `anon`/`public`.
4. Auth settings: email confirmation, minimum password length/strength, leaked-password protection (this may need Pro, so verify), signup enabled, redirect URLs, JWT expiry, and rate limits.
5. Storage buckets: public vs private, size/MIME limits, policies.
6. Extensions and unexpected grants.
7. Supabase Security/Performance Advisors output (available on Free).
8. Whether any key other than the publishable (anon) key has been shared or committed anywhere. Rotate the service-role key if it was ever pasted into chat or tooling.

## Access I need (least privilege)
Preferred: you run the read-only audit SQL I provide, or you give me a **Supabase personal access token** scoped to this project, supplied via an environment variable in your own terminal, never pasted in chat or committed.
Do NOT send the service-role key or the DB password.

## Planned controls
Supabase Auth only; SecureStore for tokens; RLS on everything with tenant helper functions; RPC-only financial writes; server-side price recomputation; idempotency keys; append-only audit logs; Edge Function secrets for payment providers; login throttling via Supabase's built-in auth rate limits plus app-side lockout UX; automated cross-tenant RLS tests in CI.
