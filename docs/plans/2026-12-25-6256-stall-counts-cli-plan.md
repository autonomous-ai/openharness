# Desktop stalls · CLI plan · #6256

**Base** `17048be45a`. [Design](2026-12-25-6256-stall-counts-cli-design.md). Use docs/joining/phases.md phase 3. One high-effort task because the names and advertised revision must agree.

**Files** `cli/src/lib/appProductUsageReport.spec.ts`, `cli/src/gateway/accountRoutes.spec.ts`, `cli/src/lib/appProductUsageReport.ts`, `cli/src/core/api.ts`.

1. Commit the failing tests first. In the proxy spec independently expect 11 places with two counters per place and the three day counts. Check all 25 together in the native macOS fixture, one known counter with an unknown place, unknown alone, legacy report, a different platform and forbidden values. Exercise the existing 32-key and 1,000 caps. Move the old Layout assertion to a minimum of 11 and assert exactly 12 for the stalls. In the gateway spec check that the signed-in report goes through the existing route unchanged with the fixed names and drops a mixed unknown once. Record the missing vocabulary and rejected valid report.
2. In the existing proxy derive the macOS subset from `PRODUCT_USAGE_METRICS` and the literal stall prefix. Use only the already validated Desktop context. No duplicate list of names or broad health prefix. Change only `APP_USAGE_VOCABULARY` from 11 to 12 in core/api.ts. Keep the existing answer and retry handling.
3. Commit the passing change. Repeat the tests, review the whole diff, then a fresh find-only core review at the final head. Send the local head for the leader's read.

## Verification

From cli/ run `HARNESS_TEST_WORKERS=4 npm test -- src/lib/appProductUsageReport.spec.ts src/gateway/accountRoutes.spec.ts src/core/serviceRoutes.spec.ts`. Check the contract and the older proxy paths, then `npm run typecheck`. The existing mock gateway and route exercise the full changed boundary. No live account, new transport, workflow or deployment. Backend report verification is in the first part. `scripts/local-checks.py --list` selects cli-core, run by the batch keeper at the closed head on macOS. No other manual workflow applies.
