# Desktop stall counts for the backend · #6256 Implementation Plan

> **For agentic workers:** Use docs/joining/phases.md phase 3 after the leader's go. Steps use checkbox syntax. Keep the failing test separate from the implementation in each behavior task.

**Goal** Report how often visible macOS Desktop stalls reach one and five seconds, where they occur and how many watched collector-days they affect.

**Architecture** The two health contracts supply the same fixed names to the existing signed-in route and daily reader. The reader interprets the aggregate rows already fetched by `usage:daily`. The existing release and platform margins retain their own coverage threshold.

**Tech stack** TypeScript, Fastify, Vitest, Prisma and MongoDB.

**Spec** [Approved backend design](2026-12-25-6256-stall-counts-backend-design.md) at base `714244d3a5`.

| Task | Depends on | Effort |
| --- | --- | --- |
| 1. Fixed names and signed-in reports | None | high |
| 2. Daily health readout | 1 | high |
| 3. Measurement guide | 2 | medium |

## Global constraints

- Accept exactly 25 new `health_desktop_` names. Keep `HEALTH_MEASURES` intact. The only CLI edit is the byte-identical health contract mirror. CLI forwarding and vocabulary 12 follow the backend. Desktop and privacy page wording follow the CLI.
- The watch covers visible Desktop on the local Mac. Each event belongs to one place and one bucket. The five-second days are included in the one-second days. Never add day counts.
- Fixed names and aggregate counts only. Exclude chip, stack, duration, time of day, filename, agent, account and device labels. Keep the current preference and receipt in the existing transaction. Accepted increments enter the existing in-memory sums after commit and flush separately. A process exit before flush can lose counts.
- Reuse the existing daily read and its 50,000-row margin cap and warning. No new query, join, schema, durable state, proxy, core API, setting or app change.

## Review focus

- An older client can report Desktop coverage without a watch. Task 2 tests unknown coverage.
- A late event can arrive before its watch count. Task 2 preserves the observed event and leaves missing counts unknown.
- Multiple stalls on one watched day must not inflate day counts. Task 2 tests overlapping days and separate event totals.
- An unknown place or extra label must never enter storage or a response. Task 1 tests mixed and unknown-only reports.
- A retry, stale revision or opt-out must not inflate the totals. Task 1 tests the existing receipt and preference boundary.

## Task 1 · Fixed names and signed-in reports

**Files** Modify `backend/src/types/productHealthContract.ts` and `cli/src/lib/productHealthContract.ts`. Test in `backend/src/routes/productUsage.test.ts` and `backend/src/lib/productUsage.test.ts`.

**Interface** Export `DESKTOP_STALL_PLACES` as a readonly literal tuple in both copies. Extend `PRODUCT_HEALTH_METRICS` with the two names per place and three day counters. The existing `PRODUCT_USAGE_METRICS` feeds both `REPORT_NAMES` and `DAILY_PRODUCT_METRICS`.

- [ ] Add the route test `accepts exactly the 25 Desktop stall names`. Build expectations independently of the production tuple.

```ts
const places = ['clipboard', 'process_start', 'file_io', 'file_sync', 'socket_wait', 'webview',
  'text_layout', 'raster_wait', 'swift_handler', 'dart', 'other']
const names = [...places.flatMap(place => [
  `health_desktop_stall_${place}_1s_to_5s`, `health_desktop_stall_${place}_over_5s`,
]), 'health_desktop_stall_watched', 'health_desktop_stall_day_over_1s', 'health_desktop_stall_day_over_5s']
expect(PRODUCT_USAGE_METRICS.filter(name => /^health_\w+_stall_/.test(name)).sort()).toEqual([...names].sort())
```

- [ ] Use `submit` with `good`, a production Desktop context (`1.2.73`, `macos`) and all 25 values set to 1. Assert 200 and `toHaveBeenCalledExactlyOnceWith('account', payload)` on `methods.ingestProductUsage`. Add `health_desktop_stall_PRIVATE_CANARY_over_5s` and `health_cli_stall_watched` to a second report. Expect the same 25 plus `health_desktop_report_unknown_metric: 1`, with no canary in the response. An unknown-only report returns 400, an unsigned report 401 and a known count of −1 returns 400. None reaches ingestion.
- [ ] Add `keeps stall counts behind the current preference and receipt` using `choices`, `report`, `now` and `flushRelayUsage` in the library test. Send `health_desktop_stall_watched: 1` and `health_desktop_stall_dart_over_5s: 3` in the same production context. Expect `CHOICE_CHANGED` with no receipt or increments for disabled revision 0 and enabled revision 1 against report revision 0. With matching enabled revision, ingest once, set `db.productUsageReceipt.findMany` to return the committed ID, replay it and flush. Expect one set of six increments across daily, release and platform totals. Check that development produces no writes.
- [ ] From `backend/` run `HARNESS_TEST_WORKERS=4 npm test -- src/routes/productUsage.test.ts src/lib/productUsage.test.ts -t 'stall'`. Expect red on the missing 25 names. Record the failing assertions before implementation.
- [ ] Declare the literal places in the order above. In `PRODUCT_HEALTH_METRICS`, use `DESKTOP_STALL_PLACES.flatMap` with literal template types for the two Desktop keys, followed by the three literal day keys. Copy the contract byte for byte. Keep the route and ingestion logic as it stands.
- [ ] Run `HARNESS_TEST_WORKERS=4 npm test -- src/routes/productUsage.test.ts src/lib/productUsage.test.ts src/analytics/productHealth.test.ts` in `backend/`. Expect green including the mirror, uniqueness and consent checks. Record the red and green results separately.

## Task 2 · Daily health readout

**Files** Modify `backend/src/analytics/productHealth.ts`. Test in `backend/src/analytics/productHealth.test.ts`.

**Interface** Use `DESKTOP_STALL_PLACES` from Task 1. Add `desktopStalls` to each `dailyProductHealth(rows: Row[], now: Date)` daily row and `definitions.desktopStalls` to its return value. Use the existing `signals` and `breakdowns` for raw observations.

- [ ] Add `counts each stall once and keeps overlapping days separate`. Use UTC rows for 2026-10-01 with the `health_desktop_stall_` prefix. Set `watched` to 8, `day_over_1s` to 3, `day_over_5s` to 2, `dart_1s_to_5s` to 4, `dart_over_5s` to 2 and `other_over_5s` to 1. With `now` on 2026-10-04, assert

```ts
expect(data.daily[0]).toMatchObject({ desktopStalls: {
  watchedCollectorDays: 8, daysOver1s: 3, daysOver5s: 2, events: 7,
  byPlace: { dart: { from1sTo5s: 4, over5s: 2 }, other: { from1sTo5s: 0, over5s: 1 } },
} })
```

- [ ] Add `distinguishes unwatched days from watched days without stalls`. Test a legacy day with only `health_desktop_collector_days: 25` and a day with an event but no watch. Both have null watched count, missing buckets, missing day flags and event total. Preserve the observed bucket on the second day. With `stall_watched: 1` alone, expect both day flags, both buckets at every place and the event total to be zero. Assert all 11 places and no carry between dates.
- [ ] Add `reads all 25 stall totals and suppresses sparse margins`. Import `DAILY_PRODUCT_METRICS` from `./dailyProductUsage.js` and check all 25 appear once. Use values 1 through 22 in the event cells to check every place and the sum of 253. Add release `1.2.73` with 19 Desktop collector-days, platform `macos` with 20 and a second release without collector coverage. Expect only the platform margin, two suppressed groups, no suppressed release labels or values, and no margin counts in the daily event sum. Assert the definition names watched collector-days, overlap and each observation gap below.
- [ ] Run `HARNESS_TEST_WORKERS=4 npm test -- src/analytics/productHealth.test.ts -t 'stall'` in `backend/`. Expect red on the missing readout and definition.
- [ ] Build the readout from each day's existing `c` in `dailyProductHealth`. Use the fixed tuple to build `byPlace`. Each count is a number or null. Keep a present value, otherwise use zero only with positive `stall_watched`. Set `events` to the sum of the 22 cells with coverage and null otherwise. Read the two day counts independently. Keep the existing `health_desktop_collector_days` margin threshold.
- [ ] Explain in `definitions.desktopStalls` that watched collector-days cover visible macOS Desktop, that the five-second days also count for one second and that forced quits, early startup, hidden stalls, a missing proxy answer, sharing off and missed delivery can leave gaps.
- [ ] Run `HARNESS_TEST_WORKERS=4 npm test -- src/analytics/productHealth.test.ts src/analytics/dailyProductUsage.test.ts src/analytics/standalone.test.ts` in `backend/`. Expect green including older rows, margins and standalone loading.

## Task 3 · Measurement guide

**File** Modify `docs/product-measurement.md` only. Documentation task with no red test.

- [ ] Near the Desktop frame measures, explain the backend's `health.daily[].desktopStalls` fields and the 25 `health_desktop_stall_` names. Describe the two event buckets (at least one second and under five, then at least five seconds), watched collector-days, unknown versus zero, overlapping day flags and all six gaps in Task 2. Distinguish the existing 20-collector margin threshold from the watched count. State that the backend accepts the names first and that recording needs the later CLI vocabulary 12 and Desktop watcher.
- [ ] Check the wording against the report and design. Keep the privacy page with Desktop.

## Verification

- On MacbookPro, use the locked dependencies and `HARNESS_TEST_WORKERS=4` for each test. Run the targeted backend checks above, `npm run typecheck` and `npm run build` in `backend/`. In `cli/` run `npm run typecheck` and `npm test -- src/lib/appProductUsageReport.spec.ts src/lib/productUsageSignals.spec.ts src/gateway/productUsage.spec.ts` with the same worker limit. Expect existing proxy and hn checks to pass. Compare both contract files with `cmp` and run `git diff --check`.
- Run `HARNESS_TEST_WORKERS=4 npm run test:integration -- integration/productUsageConflicts.test.ts` from `backend/` against its own loopback replica set. Check the receipt retry and concurrent totals. For the standalone report, use a fresh disposable loopback replica set with the same setup as that fixture. Seed a synthetic signed-in Desktop report through the existing ingestion path, retry its receipt and flush. Run `npm run usage:daily -- 14` in `backend/` with only the isolated `DATABASE_URL` and runtime path. Verify one copy of the event totals, the watched count, the overlapping day counts, suppressed sparse labels and the existing margin warning field. Stop the replica set. This local check has no manual workflow. No production access or deploy.
- Record the before and after row and increment counts for the same 25-name fixture. The old vocabulary admits none of these names. Check the existing unknown-report signal separately. The new one adds at most 25 daily rows and 25 in each of the two margins, at most 75 increments before any late signal. Check that the reader uses the same queries and bounds.
- After normal review, two fresh independent find-only security reviewers check the same head for consent, retry, bounded names, disclosure and suppression. Repeat both on a changed head. The batch keeper owns the core review.
- `python3 scripts/local-checks.py --list` on the task paths selects only `cli-core` because `cli/src/lib/productHealthContract.ts` is in `cli/src/architecture.coreFiles.txt`. Run `HARNESS_TEST_WORKERS=4 python3 scripts/local-checks.py --run` once at the clean closed batch head on macOS and retain its `npm run test:core` receipt. No other checks from What PR CI does not run apply. The CLI edit is a contract mirror and the change runs on the backend.
