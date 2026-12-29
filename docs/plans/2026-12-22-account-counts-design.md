# Account add, sign-in and remove counts (#5944)

## Why

Neither app nor the daemon counts an account add, sign-in or removal, so nobody can see whether these work for
people (AGENTS.md 8). The Desktop adds, signs in and removes accounts today; the phone signs in (System default) and
will add and remove (#5942). Counting in the daemon counts every app alike, once.

## Goals, non-goals

- **Goal:** one count per real attempt, by engine and how it ended, from fixed values only.
- **Not:** who did it, which account, which computer, the error text, timings, or a funnel per person.
- **Not:** a count in either app. The apps do not change.

## Approaches

1. **The daemon's product usage report, as the account switch counts do (#5661)** (chosen). Fixed names in
   `cli/src/lib/productUsageContract.ts` and its byte-identical backend copy, allowed by `SERVICE_METRICS`, counted
   with `core.count` from the services that run the actions, outside the core. Already stored, sent, capped and
   expired; no new route, model or migration.
2. **A count in each app.** Two copies of the same rules, and a count lost when an app is closed mid-action; the PM's
   condition rules it out.
3. **A new report of its own** (as `dial-usage.json`). A second path for the same kind of number; AGENTS.md 1 rules it
   out.

## Design

### Fields and fixed values

Each count is one product usage metric name, a fixed string, with a per-day total. Nothing else is recorded.

| Action | Name | Engine | How it ended |
|---|---|---|---|
| Add | `account_add_<engine>_<end>` | `claude`, `codex` | `ok`, `too_many`, `failed` |
| Sign in | `account_sign_in_<engine>_<end>` | `claude`, `codex` | `done`, `failed`, `refused`, `expired`, `cancelled`, `not_started`, `already_added` (#5899: a login another added account has) |
| Remove | `account_remove_<engine>_<end>` | `claude`, `codex` | `ok`, `in_use`, `failed` |

24 names, written out in the contract as `PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS` (no name built at run time), spread
into `PRODUCT_USAGE_METRICS` and `SERVICE_METRICS`.

**What each end means**

- **Add** (`cli/src/services/accounts.ts` `add`, `cli/src/accounts/folders.ts` `make`):
  - `ok` only when a new account folder was made (`made`). A repeat of the same `creationId` returns the same account
    and counts nothing, so a retry counts once.
  - `too_many` for `TOO_MANY`, `failed` for `FAILED` or a throw.
  - Not counted: `INVALID_REQUEST`, `FOLDER_REFUSED`, `OWNER_REQUIRED`. They are refusals of a request, not attempts.
- **Sign in** (`cli/src/lib/engineSignIn.ts` `EngineSignIns`, run by `cli/src/services/engineProbe.ts`):
  - Counted once per sign-in job, when it ends: every started job closes exactly once (`unclosed`).
  - `done` on exit 0; `failed` on a non-zero exit or a redirect that could not be handed back; `refused` when the
    page is not the engine's own or no page came; `expired` at the 15-minute limit; `cancelled` on a cancel or when a
    new attempt replaces it (Try again); `not_started` when the engine could not start (`ENGINE_UNAVAILABLE`,
    `ENGINE_LAUNCH_REFUSED`, a spawn error).
  - Polls, a repeat after `done`, a saved state read (`{account}`), `firstRun`, and refusals before any job
    (`SIGN_IN_BUSY`, `OWNER_REQUIRED`, `ACCOUNT_NOT_FOUND`, …) count nothing.
  - An account's sign-in and System default's are counted alike. Both are a person signing in an engine; a split
    would add names nobody acts on. **My call.**
  - A job ended by an account's removal (`endAll`) counts nothing: the person removed the account, not the sign-in.
    One ended before, or cancelled or replaced before and still running (a Claude Code in its 60 s, one beside),
    keeps its own count.
- **Remove** (`accounts.ts` `remove`, `folders.ts` `removeOne`):
  - `ok` when the account is gone; `in_use` when an agent uses it or is switching to it; `failed` when its sign-out
    failed or took too long (`SIGN_OUT_FAILED`) or on a throw.
  - `NOT_FOUND` counts nothing: the Desktop retries a remove that already worked and reads `NOT_FOUND` as done, and
    the engine of a gone account is not known.

### Where it is sent, how long it is kept

The existing product usage path, unchanged:

- **On the computer:** `<data dir>/product-usage/<hash>.json`, per UTC day, at most 100,000 a day per name, at most
  256 KiB, days older than 35 dropped. Only while signed in and while product usage sharing is on.
- **Sent:** `POST /api/product-usage/report`, at most every 5 minutes, at most 64 names a report, retried under the
  same report id (counted once by `ProductUsageReceipt`).
- **On the backend:** `ProductUsageTotal`, one row per day and name, no identity of any kind, kept 396 days.

### Outside the core

The counts are made in the accounts and engineProbe services (the edge host, or in the core's process only where it
runs services in-process). In the edge host each process hands them to the core as a `count` query
(`services/accountsProcess.ts`, `services/engineProbeProcess.ts`), as the workspaces process does. The core changes
only by a list of names it allows (`serviceMetrics.ts`), the same files #5661's switch counts changed; it gains no
rule, branch or record for this.

### Design checklist (docs/feature-design-rules.md)

| Line | Answer |
|---|---|
| Growth | 24 fixed names; per day, a total per name. Bounded by the existing caps (100,000 a day, 64 a report, 256 KiB). |
| Concurrency | `core.count` adds to the day's total; repeats of one add or one remove are merged (`once`), and a sign-in job ends once. |
| Read cost | None on a request path: a count is a fire-and-forget `service_query`. |
| Scale | 24 more rows a day at most on the backend, whatever the number of people. |
| Compatibility | An older backend drops unknown names and counts `health_cli_report_unknown_metric`; the backend ships first. Older apps need nothing. |
| Migration, rollback | None: `metric` is a string column. Rolling back the CLI stops the counts; old rows expire. |
| Audience | Harness staff reading the product usage totals. |
| Identity | None: a name and a day's total. No account, email, path, computer, error text or time of day. |
| Failure | A count lost on the way is lost (as every product usage count); the action is never affected. |
| Platforms | The daemon on macOS, Windows and Linux; every app that sends these requests is counted. |

### Tests (red first)

- Each action counted once: an add, a sign-in that ends `done`, a remove each give one count of the right name.
- A retry counted once: the same `creationId` twice gives one `account_add_*_ok`; polling a finished sign-in and a
  repeat after `done` add nothing; a remove that answers `NOT_FOUND` adds nothing.
- Each end of each action gives its name, and only names in the contract are ever counted.
- No identifier: every counted value is one of the 24 fixed names (checked against the contract), and the call carries
  nothing else.
- Backend: the 24 names are accepted by the report route; the CLI and backend contracts stay byte-identical.

### Docs

`docs/product-measurement.md` gains an "Account add, sign-in and remove" section beside "Switches between accounts".

## Release

One PR. The backend (its contract copy) is released before the CLI that sends the names.
