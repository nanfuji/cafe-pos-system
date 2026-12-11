# Known Issues & Unresolved Risks

Source: `docs/qa/QA_REPORT_001.md`, `QA_REPORT_002.md`. No CRITICAL or HIGH issues open. This is not a claim that the app is bug-free.

| ID | Sev | Issue | Plan |
|---|---|---|---|
| L-1 | LOW | No `updated_at` trigger | Add when editing UIs exist |
| L-2 | LOW | `branch_ids` not validated against the business | Validate in the member-write RPC |
| L-3 | LOW | No last-owner guard | Add with employee-management RPCs |
| L-4 | LOW | 3 unindexed FKs, 1 unused index (INFO) | Index in the next schema migration |
| L-5 | LOW | Soft-deleted businesses are not counted in the 5-business cap | Revisit when delete RPC exists |
| L-6 | LOW | Business cap is check-then-insert (race) | Advisory lock |
| E-1 | ENH | Senior/PWD VAT exemption, per-order vs per-line rounding | Phase 3 pricing |
| – | RISK | Need RPCs to restore a business and to change currency/timezone | Phase 5 |
| – | RISK | Not tested: real PostgREST/JWT path, Auth dashboard settings, concurrency | Phase 7 |

Auth dashboard settings (email confirmation, password policy, anonymous sign-ins) still need manual verification.
