# Dial active funnel (#5604)

Extends [the dial usage counts design](2026-11-23-dial-usage-counts-design.md): same files, same gateway pass, same
daily review, same rules for what leaves the computer.

## Intent

Ken (2026-12-17) wants to see whether people who get a dial keep using it day to day, **counting the dial ringing them as
use** ("tinh notify la active luon"). He wants one funnel a day in the daily dial review:

1. computers with a dial connected that day;
2. of them, computers **active** that day;
3. active computers active again 1, 7 and 28 days later;
4. new dials (a computer whose dial connected for the first time that day): how many, how many of them active that same
   day, and how many active again 1, 7 and 28 days later.

**Active** (Ken): a computer with a dial connected that day that either used the dial (what
`dial_used_installation_days` counts: voice, open, a press) or had a notice shown on a dial (result `shown`; `no_dial`
and `limited` do not count).

**Deadline** (Ken via the leader): `ready-to-merge` by 2026-12-17 19:00 UTC, the CLI live before 2026-12-18 00:00 UTC
so that Friday is the funnel's first full day. Smallest change that does the funnel; anything else goes on Found, not
done.

## Goals, non-goals, anti-goals

- **Goals:** the funnel above, every day, in the `dial` section of usage:daily, from computers' daily totals.
- **Non-goals:** no change to what the dial rings or shows; no per-person or per-dial identity; no new screen; no
  change to the existing dial rows; nothing beyond the funnel.
- **Anti-goals:** a cohort that becomes an identifier (a first-connection date leaving the computer); a funnel whose
  rows mix CLIs that count active with ones that cannot, so a rate reads lower than it is; a second scheduler.

## Reality

- The devices (`cli/src/cable/dialUsage.ts`) set the day's flags into their file (`cable/dialUsageFile.ts`): `used()`
  sets `dial_connected_installation_days`, `dial_used_installation_days` and, once ever, `dial_first_use_installations`;
  `noticed(engine, result, kind)` is called once a notice's result is known and sets `dial_notice_installation_days`
  for every result but `not needed`, with the result as an event count (`dial_notice_shown`, `_no_dial`, `_limited`).
  A `shown` result needs `cable.isConnected` (`cable/notices.ts` answers `no dial` otherwise).
- A computer's first connection is flagged once ever as `dial_first_agent_first_<bucket>_installations`, spent when the
  first-agent clock ends (the first agent on the dial, or `none_1h` an hour after the attach).
- The gateway (`cli/src/gateway/dialUsage.ts` `mergeDial`, run at each report tick from `gateway/productUsage.ts`)
  closes each day once, oldest first, and derives what only it knows: the returns `dial_d{1,7,28}_returning_installations`
  from `usedDays`, a list of dates kept in its local queue file within the 35-day window (`PRODUCT_USAGE_DAYS`). A return
  is counted on its return day N+L, since the backend takes a report for the last three days only.
- The review (`backend/src/analytics/dailyDialReview.ts`) shows computer counts under the `<5` rule (`line`), and reads
  28 days of totals, 56 for the used days the N+28 returns are rated against (`COHORT_NAMES`).
- The names are listed twice, `cli/src/lib/dialUsageContract.ts` and `backend/src/types/dialUsage.ts`; a backend that
  does not know a name refuses the whole report, and the gateway drops that report's dial counts (Design 5 of the dial
  usage design).
- None of these CLI files is a core file (`cli/src/architecture.coreFiles.txt`); `lib/dialUsageContract.spec.ts` is a
  core spec, so the cli-core local gate applies.

## Approaches

- **A (picked by the leader, 2026-12-17):** a device flag, `dial_active_installation_days`, set where both halves of
  "active" are seen (with the funnel's base beside it, Decided 3), and the returns and the new-dial rows derived in the gateway's existing day close, which keeps an `activeDays` list
  beside `usedDays` and the computer's new-dial date locally. One definition, in one place; the day-close pass and its
  bounds are reused.
- **B:** derive active in the gateway alone, from the used flag or `dial_notice_shown > 0`. No device change, but the
  gateway forgets a day's event counts when the devices' file starts a new series, so a day that only rang can be lost,
  and the definition is split across two places.
- **C:** narrow `dial_notice_installation_days` to `shown` and add totals in the backend. Cannot work: daily totals
  cannot tell whether the computers that used the dial and those that had a notice are the same ones.

## Decided

1. **Active flag (device).** `dial_active_installation_days`, a day flag in the devices' file, set by `used()` (with the
   flags it sets today) and by `noticed()` when the result is `shown` and a dial is attached (`attaches > 0`, the guard
   `used()` has: a Wi-Fi device is no dial; builder's call, from Ken's "shown on a dial"). There it also sets
   `dial_connected_installation_days`, as `used()` does, so a day active is always a day connected even when a sleep held
   the midnight timer. `not needed`, `no dial` and `limited` set nothing new. (Leader, approach A.)
2. **`dial_notice_installation_days` stays as it is** (leader, 2026-12-17): it is counted once the result is known, for
   every result but `not needed`, and the review shows it as "Any notice (computer-days)", the base of the per-result
   Reach rows; narrowing it to `shown` would break that base. Active has its own flag, set only on `shown`, so there is
   one definition of active.
3. **Funnel base.** `dial_funnel_connected_installation_days`, a day flag the devices set wherever they set
   `dial_connected_installation_days`. It comes only from CLIs that count active, so every funnel row comes from the same
   CLIs (leader). It is the devices' flag, not the gateway's (builder's call, from the builder check): the gateway and the
   devices are separate processes and can run different versions for a while after an update, and only the component
   that sets the active flag can say that it counts active.
4. **Active returns.** At each day's close, when the day is active, for each L in 1, 7, 28: if the day L days earlier is
   in `activeDays`, add `dial_active_d{L}_returning_installations` on this day; then the day joins `activeDays`.
5. **New dials: the first plug-in day** (Ken, 2026-12-17: "muốn cắm dial là ghi nhận ngày đầu tiên"; change of item).
   - **Devices.** The first day a dial is ever connected, the devices set a once-ever flag,
     `dial_first_attach_installations`. It is set in the one place that sets the connected and funnel flags
     (`connected()`), so the attach, the sign-in read that finds a dial already attached, a use and a shown notice all
     count, whichever comes first, with or without an agent running. The devices' file keeps the mark as it keeps its
     other once-ever marks (`firstEver`), as a new `attachedBefore` mark: a file made fresh takes it from `hadDial()`,
     as `connectedBefore` does, and a file from before this release reads it as its `connectedBefore` or `hadDial()`.
     So a computer that connected a dial before this release never counts as new.
   - **Gateway.** At a day's close, if `dial_first_attach_installations` is set that day and the day carries
     `dial_funnel_connected_installation_days` (devices that count active), the day is the computer's new-dial day: add
     `dial_new_installations`, and `dial_new_active_installations` when the day is also active. The gateway keeps the date
     as `newDialDay` in its local record only. At each later active day D, if D − L is `newDialDay` for L in 1, 7, 28,
     add `dial_new_d{L}_returning_installations` on D. `dial_first_agent_first_*` stays as it is for its own rows.
6. **Review.** A "Funnel" section in each of outside-the-team and team, under the `<5` rule:
   - Connected (computer-days): `dial_funnel_connected_installation_days`
   - Active: used the dial or a notice shown (computer-days): `dial_active_installation_days`
   - for each L: Active on day N (N+L complete), Again on N+L
   - New dials (distinct computers), New dials active that day (distinct computers)
   - for each L: New dials on day N (N+L complete), New dials active again on N+L

   Rows with nothing hide, as every review row does. A limits line says: the funnel counts only computers on a CLI that
   counts active (from the release that carries this change, 2026-12-18); before it, the Used and Return rows are the
   used-only numbers (voice, open, a press); a new dial counts on the day its dial is first plugged in, and a computer
   that connected a dial before that release never counts as new; a return is active on exactly
   day N+L, not within L days, as the used returns are (leader), so D7 is not "within a week"; D7 and D28 fill in as the
   days pass.
7. **Release order** (leader): the backend that knows the new names deploys first, then the CLI, the same evening
   (2026-12-17, before 00:00 UTC). Ken lifted the 07:00 to 16:00 Vietnam release window for this release; the PM merges,
   runs the CLI end to end and releases. The PR body names the order.

## Design (docs/feature-design-rules.md)

1. **Growth:** 11 new names a computer-day at most (3 device flags, 8 gateway-derived), each a 0/1 flag, in the one daily
   report; daily totals in `product_usage_totals`, deleted by the existing 396-day TTL. On the computer: `activeDays`, at
   most 35 dates, pruned by the existing `validDay` window as `usedDays` is, and `newDialDay`, one date or none, dropped
   past the same window. Nothing new to delete on the backend.
2. **Concurrency:** the existing gateway tick and queue-file write; the devices' existing batched file writes.
3. **Read cost:** the review reads 28 days of totals; the bases the N+L rows are rated against
   (`dial_active_installation_days`, `dial_new_installations`) join `COHORT_NAMES` and are read 56 days, as the used days
   are, on the existing (day, name) index: 2 names × 3 prefixes × 28 more days, at most 168 more rows. The returns
   themselves are counted on their own day, so 28 days covers them.
4. **Scale:** no new report, file or write; one more list in the gateway's queue file (35 short dates at most).
5. **Compatibility:** older CLIs send none of the new names, and the funnel rows show only CLIs that do. An older backend
   refuses a report holding the new names, so the backend deploys before the CLI (Decided 7). A queue file from before
   this has no `activeDays` or `newDialDay` and reads as none.
6. **Migration/rollback:** none; removing the names stops the counts.
7. **Audience:** written by clients, read by the team's review.
8. **Identity:** the existing report's account link only. Only daily 0/1 totals leave the computer; the new-dial date and
   `activeDays` stay in the gateway's local queue file, never sent, and no cohort or date is ever a name or a value of a
   report.
9. **Failure:** the gateway's existing retry and backoff; a return day that misses the three-day window is lost, as the
   used returns are; coverage via `health_cli_collector_days`.
10. **Platforms:** macOS, Windows, Linux, the same names (on Windows the devices component runs inside the core, #4513:
    no core rule changes).
11. **Measures:** these names are the measures; they carry no content or identifier.

## Left to the builder

The tests at each layer (devices flag, gateway close, contract lists on both sides, review rows and limits line), the
order of the names in the lists, and the review's exact row labels within the Decided wording.
