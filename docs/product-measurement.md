# Product measurement and the daily improvement review

We use aggregated product signals to decide what to reproduce, fix and measure next. We do not
inspect people's work to explain a count, and a daily review does not imply a daily release or an
automatically proven improvement. Changes still need review, tests and a deliberate release.

## Measurements and their limits

| Question | Signal | Interpretation |
| --- | --- | --- |
| Does first measured use lead to work? | First-launch installation cohorts; work and first text response within 24 hours; the first launch's engine (`first_launch_engine_opencode`, `_claude`, `_codex`, `_other`) and, for Claude Code and Codex, whether that engine had a credential here (`first_launch_<engine>_signed_in`, `_signed_out`, `_unknown`) | Same participating installation, not signup conversion, same-task success or unique people. Existing users enter when updated; mature only after the full follow-up day ends. The credential is one presence check per installation, in the gateway (`cli/src/lib/engineAccount.ts`: a file stat'ed or parsed for a token, a Keychain item looked up without its secret); it reads the gateway's own environment and starts no login shell, so a key only a shell profile exports reads as signed out on a daemon launchd or systemd started. `unknown` is a Codex that keeps its tokens in the OS keyring, or a check that failed. An answer lost to a stop or a choice change leaves the engine count without one. |
| Where does a launch stall or fail? | Pending install/model/native waits; observed launch created/failed/cancelled/unconfirmed; fixed failure categories and duration buckets; an `other` failure's code (`launch_failed_code_<code>`); a created launch whose engine then did not start (`launch_late_failed`, by code in `launch_late_failed_code_<code>`) | Polls are not attempts. Missing outcomes, daemon restarts and the 15-minute observation bound reduce coverage. Inspect unknowns alongside failures. Codes are the daemon's own fixed names, lower-cased (`LAUNCH_ERROR_CODES`); `unlisted` is a code not in the list and `none` a failure that named none, so the codes add up to `launch_failed_other`. A late failure (the new-pane watcher's ENGINE_DID_NOT_START, ENGINE_NOT_INSTALLED or START_TIMEOUT, set after the reply said created) is one of the `launch_created`, never a `launch_failed`; the gateway reads it from the agent's own announcement for 15 minutes after the launch was created, and earlier CLI releases counted these only as created (compare releases separately). A create correctly turned down is `launch_refused`, by code in `launch_refused_code_<code>`, and never a `launch_failed`: the refusal set is exactly SESSION_IN_HARNESS, SESSION_OPEN_ELSEWHERE, SESSION_OPEN_IN_TERMINAL, SESSION_BUSY_IN_TERMINAL and INVALID_REQUEST (opening a conversation that is already a harness or is open elsewhere, a cloud agent with no task or repository); earlier releases counted them as `launch_failed_other`. `launch_agent_started`, `_created`, `_failed` and `_refused` count again the launches whose create carried a `startedBy` (an agent started it); the totals keep counting every launch, so a person's own launches are the total less the agent twin. |
| Which actions break? | Create, resume, restart, model-change, history, fork, close, delete, search, history paging, Store list/install/update/remove, model list/download/start/stop and browser-open requests, fixed outcomes/errors and latency buckets; the code of an `other` create or resume refusal (`create_error_code_<code>`, `resume_error_code_<code>`), and of every delete or restart refusal (`delete_error_code_<code>`, `restart_error_code_<code>`; the phone's again apart, `phone_delete_error_code_<code>`, `phone_restart_error_code_<code>`) | Request acceptance is not task success. Pending/unknown requests are separate from completed replies. Until #6480 every close counter (`close_*`, `request_<source>_close_*`) also counted looks at what an agent still runs, and queued Stops called off: compare them by release across it. A person's message (`request_<source>_message_*`), which nothing answers, is `ok` once its engine took it (its turn began, or it left the composer), `failed` by what the person was told (`not_found`, `unavailable`, `conflict` for a pane busy with a dialog or a full queue, `timeout`, `invalid`, `other`), `unknown` when typed and never confirmed, `cancelled` when stopped; from the CLI release that carries it (an older one counts only `started`), and not yet for cloud agents. Requests are also counted by source: `app`, `tool`, `automatic` (fixed polls, whichever app makes them), `unknown` and `phone` — the phone marks the requests the daemon measures (`usageSurface: 'phone'`, inside the E2EE payload); older phones still count as `app`. Each code family adds up to its `create_error_other` or `resume_error_other`; the delete and restart families add up to `delete_failed` and `restart_failed`, whatever the kind (the phone's 2026-10-19 refusals were `other` and `setup`). |
| Does work get a response promptly? | First text response buckets; over-one-minute waits; error events; matched ends without text; interruptions | Includes automation. Tool-only turns, interruptions and missing lifecycle events can explain missing text. No message is inspected. |
| Do installations return to work? | D1/D7/D28 working-day cohorts, consecutive complete-week and calendar-month returns, return after a seven-day gap | Any working day can be a cohort; not new-signup retention. A D7 or D28 return is counted on the return day, a D1 return on its cohort's day. Local date flags produce unlinked totals. Opt-outs, reinstallations, resets and missing uploads affect results. |
| Was the task useful? | Optional Completed / Partly completed / Not completed plus five fixed reason choices from clients that offer feedback; current Desktop Settings no longer exposes feedback controls | Voluntary and self-selected; not representative success or satisfaction. There is no free-text input. |
| Is there usage at all? | Active and working computer counts; app opens; older-client relay totals, the phone's also by release and with debug/simulator builds apart | Background windows can count as active. An open is a surface going from no attached window to one, not each connection (the desktop holds one per machine and redials). Relay events are not distinct people; the populations must not be added together. `relay_mobile_opens` still counts every phone socket open, a reconnect included (on 2026-10-19/20 one simulator left open made 15,104 against 344 the day before). The first phone release after 1.0.8 (71) says its release and whether it is a debug or simulator build on the socket (`release`, `debug`), and each open is counted a second time: `relay_mobile_debug_opens` for a debug or simulator build, otherwise `breakdown:release:phone:<x.y.z>:relay_mobile_opens`, so the two never overlap and together equal the total for those apps. An older app, or any release that is not a plain x.y.z, counts under release `unknown`. A release's margin is shown only where the day has 20 phone collector observations, like the phone's other release margins; an Android emulator running a release build is not told apart. |
| Why are Desktop frames long, and on how many computers? | One in 60 rendered frames by duration; a sample of 50 ms or more also by its longest phase (`frame_slow_wait`, `frame_slow_build`, `frame_slow_raster`); once per collector day, the first sample over 250 ms (`frame_long_collector`) | Wait is the UI thread busy before the frame could start (on macOS and Linux the platform's main thread: timers, channel and native callbacks, synchronous IO, AppKit or GTK); build is the framework's build, layout and paint; raster is drawing. The phases add up to the samples of 50 ms or more counted beside them. `frame_long_collector` over `collector_days` is the share of collector days with a long sample: many long samples on few such days are a few computers, not a broad problem. Counted only once the computer's CLI has announced them (below), so not before a run's first report answer or behind an older CLI; compare releases separately. |

| Which features get tried and used again? | First measured installations and daily first/repeat feature reach | Locally deduplicated installation-days, not unique accounts. Reads the apps make on their own (history, history paging, Store list, model list; `PRODUCT_USAGE_AUTOMATIC_ACTIONS`) count reliability only. The Store and model lists get reach only from the request an app marks `userAction` when a person opens them (`<action>_user_*`, `PRODUCT_USAGE_USER_OPENED_ACTIONS`); history has none. |
| Where do app flows break? | Setup, Harness/tmux/clipboard steps, sign-in, workspace/remote connections, computer linking, viewer-pane opening and manual update checking/staging; a setup step whose tool was missing at a check (`setup_desktop_setup_<step>_missing`); the agents a new computer downloads beside setup (`setup_desktop_agent_download_<opencode\|codex\|claude>_started`, `_ok`, `_failed`, with under 1 min, 1–5 min and over 5 min) | Fixed started/ok/failed/cancelled/unknown counts and coarse duration buckets. Opening a viewer pane is not rendering its content; staging an update is not a successful relaunch. A setup step stays open from the first check until its tool is in place, so a tool that was missing and then installed is one ok step and one `_missing` mark; only a setup that ends failed fails its step. Earlier Desktop releases counted every check that found a tool missing as a failed step (on 2026-10-16 the Harness step read 72 failed of 221 while 0 setups failed): compare releases separately. `_missing` is any tool a check found absent or out of date (a Harness CLI older than this Desktop needs, on a computer already in use, counts too), not only new computers. A step left waiting (the review, a Linux Terminal handoff, manual mode, someone who walks away) now ends `unknown` at the 15-minute observation bound instead of `failed`, so expect `setup_*_unknown` to rise, mostly on Linux. `_missing` and the download counts are anonymous setup counts only. A download whose prerequisite (curl, Harness's Node) never arrived counts as started and failed; `ok` means the agent's program is in place, judged per engine. Desktop sign-in: `cancelled` is the person moving on (Cancel, the other button, the app closing, a phone that turned it down); `unknown` is a browser page nobody came back from in the CLI's five minutes, or a QR nobody scanned, which may be someone who left or a callback that never arrived; `failed` is the rest. Each sign-in that did not go through also counts why (`setup_desktop_sign_in_reason_<reason>`, signed-out only): the CLI's own result code lower-cased (`timeout`, `callback_error`, `exchange_failed`, `backend_error`, `daemon_busy`, …), `cancelled`, `no_result` (the CLI ended without a result line), `cli_unavailable` (it could not be started) or `other`. Until the Desktop release after 2026-10-28 every one of these was `failed` (Oct 26–27 2026: 8 and 13 a day, nearly all within 10 s): compare releases separately. |
| Where does the phone's onboarding stall? | After sign-in: waiting for the first computer, opening its session, the first message. A sign-in that went through, by button, counted again under the account's sharing. Waits past a minute split into 1–5 min, 5–15 min, 15 min–1 h and over 1 h for the computer and the first message. Once per step per sign-in: `resumed` (reopened in a run that did not sign in), "Not you? Sign out", the address sent from the share sheet, a joining computer that wants its password or is offline, `joined_after_leaving` (the computer turned up after the app left the wait), `new_account` (a sign-in that created the account). Once per install: `first_open` (signed out `setup_phone_first_open`, signed in `ui_phone_first_open`) | Stage totals per day, not a linked funnel. A wait's `ok` is a computer that turned up while its screen was open: add `joined_after_leaving` for the computers that came while the app was away (16–19 October 2026: 5 `ok` in 49 fresh waits, while 91% of the phone's people had a computer on the same account). `new_account` is an account minutes old at sign-in, its first Harness sign-in anywhere. `first_open` is set once per install by a local flag that is never sent: the step between a store's download and a sign-in. Subtract `resumed` from starts for fresh starts; an unmatched start is a closed app or a step still waiting. A resumed step's duration starts at the reopening. Signed-in sign-in counts are successes only; failures and cancels before an account remain the signed-out counts', but a success is marked `retried` (a failed or cancelled try came first in that app run) or `switched` (another button was tried first). Phone reports carry release and iOS/Android, so every phone count also splits by those two margins (above 20 collector days); debug builds are not kept. A chosen sign-out sends what is queued first (up to 2 s), so "Not you? Sign out" reaches the totals. The first message is the first line sent after the hand-over in any session, or a task typed into New Harness; before 2026-10-20 only the session the hand-over opened counted and leaving it cancelled the step (compare releases separately). Each step of a sign-in that created its account is marked `new_account` when counted and `new_account_ok` when it ends ok, so new people's funnel reads apart. The phone sends what it queued as it leaves the screen, since iOS can end a suspended app with its counts still in RAM. |
| How fast does the phone get back to work? | A launch that came back signed in, to its first computer answering (`app_start`); a dial the person asked for ("Try again", `connect_user`) apart from the app's own (`connect_auto`), beside the unchanged `remote_connect`; a stopped harness resumed from the phone, to its first live turn (`resume_recovery`) | A launch that signs in is the onboarding's and is not counted; one that leaves the screen before a computer answers (the app hidden, at the latest sent to the background) is `unknown`, one whose computers never answer stays started. What a launch waited on is counted beside it, once each, until a computer answers or the app leaves the screen (`ui_phone_app_start_<why>`): `no_computer` and `list_failed` (the account's list had none, or could not be read), `offline` (it said every computer was offline), `locked` (a computer wanted the phone's password), `connect_failed` (a dial to a computer said to be online failed) and `waited_1m` (a minute on screen); a launch can name several. An asked-for dial fails at 12 s, as Desktop Connect does. A phone dial is `failed` only when the phone knows why (locked or offline), `unknown` otherwise; the reasons (`connect_error_*`) are Desktop health counters. The phone's `remote_connect` is one computer's socket dialling, from connecting or reconnecting until it connects (`ok`) or drops (`failed`). `cancelled` is a dial still going when the app went to the background (the pause, not the app switcher or a system sheet): a suspended app never hears the socket's answer, so the dial ends there rather than staying without an outcome, and a dial after the app is back is a new count. The two dials beside it end the same way: a `connect_auto` or `connect_user` dial still going at the pause is `cancelled`, an asked-for dial's 12 s deadline goes with it, and the socket's answer after the pause counts nothing more. From build 72, the release after 1.0.8 (71), a `remote_connect`, `connect_auto` or `connect_user` dial still in progress when the app goes to the background ends `cancelled`; earlier builds, 1.0.8 (71) included, left it without an outcome (79 of the 252 `remote_connect` dials on 2026-10-20): compare releases separately. |
| Are the phone's side pages used? | Find and Computers opens, by a sideways swipe on the terminal or by a button (Computers' row in Settings, its link on a long wait at home) | Which page and which way, nothing more. Find's key and screen-reader actions are not counted; a swipe that lets Find go back opened nothing. |
| Does Desktop's Add Phone card get used, why is it skipped, and which opening leads to a new phone? | Each card has its own flow: `ui_desktop_phone_offer_*`, `phone_offer_returning_*`, `phone_offer_after_work_*`, `phone_offer_away_waited_*`, `phone_offer_away_finished_*` (all have the `ui_desktop_` prefix). `started` is on screen, `ok` its Add Phone, `cancelled` its ×, `unknown` another dismissal. Openings: `ui_desktop_add_phone_<offer\|titlebar\|menu\|account\|machines\|command>`. New phones: `ui_desktop_add_phone_paired_<same opening>`. Skips: `ui_desktop_phone_offer_skipped_<reason>` (below). | From 2026-10-26, a signed-in returning account gets the existing card once per account on this computer, only with no phone or browser and no prior × or Add Phone opening. It waits for first arrival; the local account record is written only on screen, so an unanswered card does not return at launch. An unreadable device list records nothing and retries next launch. Showing it spends the after-work offer and one slot of the away-card cap. All card flows are unbounded. The returning flow, skips and pairing counts wait in RAM for CLI vocabulary 6; older names keep their existing vocabulary. The browser counts none. See the [design](design/2026-10-20-desktop-phone-conversion.md). |

The daily product review shows `addPhonePaired` and `phoneOfferSkipped` beside `addPhoneOpenings` on its
`ui`/`desktop` `phone_offer` flow, with zero for missing opening or reason counters.

Add Phone skip reasons are a fixed list: `has_phone` (including a cached answer), `no_device_list`,
`already_shown` (a stored showing or the completed after-work decision), `stopped` (× or Add Phone opened),
`cap_reached` (the away card's combined show count is three), `not_signed_in` (including a missing account
identity or a workspace not ready), `viewer` (web or viewer window), `card_showing`, `no_storage` (missing or
unreadable local state), `account_changed` (the original account/work is no longer current), and `read_limit`
(after-work's three unanswered reads in this run). Count each path/reason pair at most once per app run.
Account-work invalidation clears the counted pairs, so another account can count again and old revisions do
not accumulate. A counter means a launch where that reason blocked that path, rather than a number of turns
or returns to the window; the same reason can count once for each distinct path. Fixed reason names and
vocabulary 6 are unchanged. No account or device identifiers, names, card text, or error content are reported.
The first sign-in path keeps
its existing fallback of offering a card when its device list cannot be read; that is an offer, not a skip.

A pairing counter uses the existing live account-join signal, only while the Add Phone dialog is open and
signed in. The dialog opens immediately while a known-key snapshot is read alongside it. Joins received
before the snapshot are held until it arrives; keys in that snapshot never count. It excludes computers and counts
each new device key once even if its notice repeats or the dialog rebuilds. A handshake alone may be an
existing phone and does not count. A second new phone can count in the same dialog. Attribution is omitted
when the opening snapshot fails or is null, the account identity is unavailable, or the account changes.
A join received while open can be attributed after closing once its snapshot arrives; notices received after
closing do not count. The snapshot never delays opening the dialog.
The snapshot and deduplication keys stay in RAM, outside the report. Returning cards use the `offer` opening;
their separate flow identifies the card. Openings measure dialogs, pairing counters measure new account keys,
and neither proves that the phone subsequently used a harness.

| Is measurement losing coverage? | Updated collector installation-days, pruned queues, full observation maps, unmatched app starts | Loss signals warrant caution. No signal does not prove complete collection. |
| How many people use Harness, and do they come back? | People active / working / new per day and per app, and D1/D2/D3/D7 returns | Sharing accounts only, staff excluded; an app open across midnight counts on both days, so prefer working returns. Working counts only turns the person's own sessions started, since the backend release after 2026-11-04: compare working returns only for cohorts that start after it. Not available before `PRODUCT_USAGE_SUBJECT_KEY` is set. |
| What do people do on the Hub? | Page views by page and signed-out/signed-in reader, the first page of a tab's visit by where it came from (direct, search, social, internal, other; classified in the browser, the referrer is never sent), clicks and submits (search, sort, like, comment, share, fork, follow, report, sign-in prompt, publish), and how long a harness page stayed visible (under 10 s, 10 s–1 min, over 1 min). A shared link (`/s/:id`, the web app) counts the same way: the page drawn by reader, what it showed (live, owner offline, private, no access, failed), how long a live harness stayed visible, and its clicks (comments, comment posted, sign-in, retry, Download app, product page), plus once when its live viewer draws | Unlinked daily totals of views, entries, clicks and dwell buckets: not people, not a funnel. Public counts that can be fabricated; directional only. Browsers sending Global Privacy Control or Do Not Track, and signed-in readers who turned sharing off, are not counted. The website's server strips cookies and auth before forwarding. |

Desktop setup and sign-in counts are enabled by default, with no onboarding checkbox. Desktop has
one “Share product usage data” row in Experimental: the switch, and “See what's shared”, which opens the shared
fields in place, signed in or not. It has no separate Privacy page or feedback controls. The browser keeps its
existing Privacy page, with the same text. Users can
turn them off in **Settings → Experimental → Share product usage data**, including before sign-in through
the app menu. Local booleans remember the preference and a pending opt-out across launches; reporting waits for
that preference to load and stays off if it cannot be read. The confirmed account preference takes
over after sign-in and is remembered for the next signed-out launch. An explicit Settings opt-out
before sign-in is applied to the account before Desktop sharing can resume; failures keep it pending
and reporting off. An account's default-on response cannot erase that pending choice. Turning sharing off discards
queued counts and open observations. It does not retract a request already sent.
The phone's **Share setup and sign-in counts** line, under its signed-out screens, is on by default too
and follows the same rules: unticking it is kept on the phone as a pending opt-out, applied to the
account at the next sign-in before phone sharing resumes; an unreadable choice is off; the confirmed
account preference is remembered for the next signed-out launch. With nowhere to keep the opt-out
(tests, the sample) it starts off. Neither native setup transport sends credentials/cookies or replays earlier actions.
Setup state already visible when sharing becomes enabled can start an observation; duration then
begins at that observation, not necessarily at installation start. The web app's pre-sign-in setup
collection stays disabled because a browser request to the backend cannot guarantee omitted cookies.
The Hub's counters, shared links' included, are the one web exception: the browser sends them to the website's own server,
which forwards them to the backend without cookies or auth, so the backend never sees a browser
credential (see the Hub endpoint below). These untrusted setup counts are
a separate population from signed-in app/daemon reports; older clients and opt-outs affect coverage. They
show observed friction at each step, **not** unique signup conversion or a linked user funnel.
Reproduce those paths with test accounts and synthetic inputs. Setup counts add no screen recordings,
click trails, stable analytics identifiers, locations, content or arbitrary properties.
The exact counter vocabulary is in [productUsage.ts](../backend/src/types/productUsage.ts); the Hub's is in
[hubMetricsContract.ts](../backend/src/lib/hubMetricsContract.ts).

From the first backend release after v1.2.93, the totals everyone reads leave out the team and the testers: a signed-in report from an
`@autonomous.ai` account is kept under `staff:<metric>`, and one from a tester's build (the phone from TestFlight,
`context.channel: 'testing'`) under `testing:<metric>`, margins included. `usage:daily` reads neither. On 16–19 October
2026 the team was 8–30% of the phone's people each day. Compare across this change separately: totals drop by what
the team and the testers sent. Signed-out setup counts have no account and still include them.

## The phone's counts, apart from the other apps

The phone app's own counts say they are the phone's, and a computer's daemon counts what the phone asks
it for under names of their own. Nothing else in a report is the phone's:

| Where | Names | What they are |
| --- | --- | --- |
| The phone's own reports (`context.surface: 'phone'`, `platform: 'ios' \| 'android'`) | `ui_phone_*` signed in, `setup_phone_*` signed out, `health_phone_collector_days`, `health_phone_report_*` | Its flows and marks in the rows above: sign-in by button, the onboarding steps, `first_open`, `app_start` and what it waited on, its dials, `resume_recovery`, the side pages |
| A computer's daemon (that computer's CLI report, `context.surface: 'cli'`) | `request_phone_<action>_<result>`, `request_phone_<action>_error_<kind>`, `request_phone_automatic_<poll>_<result>`, `phone_delete_error_code_<code>`, `phone_restart_error_code_<code>` | The requests the phone sent that computer (create, resume, restart, delete and the rest, and a typed `message`), and apart its own fixed polls, all of which it marks `usageSurface: 'phone'` inside the E2EE payload |
| Margins | `breakdown:release:phone:<release>:<metric>`, `breakdown:platform:phone:<ios\|android>:<metric>` | The phone's own counts by its release and OS, shown above 20 collector days |

Reading the phone apart:

- In a daemon's report `request_app_*` is the Desktop's and the browser's, `request_tool_*` scripts' and
  agents', `request_unknown_*` any other session's, and `request_automatic_*` every app's fixed polls (reads
  of history, history pages and the Store and model lists), the Desktop's and the phone's together. The
  phone's are counted again, apart, as `request_phone_automatic_<action>_<result>`, so the Desktop's and the
  browser's are `request_automatic_*` less those; a CLI before that counts only the total. The families with
  no source in their name (`<action>_ok`,
  `<action>_failed`, `delete_error_code_*`, `restart_error_code_*`, `create_error_code_*`, `turns_*`,
  `launch_*`) are every client's together, the phone's included: never add the phone's names to them.
- The other apps have their own prefixes: the Desktop `ui_desktop_*`, `setup_desktop_*` and
  `health_desktop_*`, hn `ui_tui_*` and `health_tui_*`, the browser `ui_web_*`.
- A phone older than 1.0.6 (68) marks none of its requests, and they count as `app`.
- Testers and the team: the phone's own reports from TestFlight (`channel: 'testing'`) are kept under
  `testing:`, an `@autonomous.ai` account's under `staff:`, and debug builds are not kept. A daemon's report
  is its computer's: the phone's requests in it go under `staff:` when that computer's account is the
  team's, but never under `testing:`, even from a TestFlight phone. On Android a Play test track installs as the store release does
  and cannot be told apart.
- The counts are UTC-day totals in `product_usage_totals` (`dayUtc`, `metric`, `value`): none names a
  person, a device or a computer (the 10-day people marks below and the
  [daily counts by account](#daily-counts-by-account) are kept apart).

Daemon reports combine participating signed-in installations, both environments.
App reports are surface-specific operation totals; never add them to daemon or relay counts.
They are not all-user counts and are not directly comparable with earlier account-cohort reports
or industry retention benchmarks. Apart from the 10-day people marks below (a keyed pseudonym, deleted on opt-out) and, once they are on, the
[daily counts by account](#daily-counts-by-account), no per-person analytics history or joining key is stored.
Authenticated requests still reach the service; infrastructure request logs and backups have their
own retention, which the release owner must verify separately. The account preference remains
linked to the account so the switch works everywhere.

## Daily counts by account

On unless the backend's switch for them is off. They start with the first CLI that sends them. The combined totals name
nobody and go on unchanged. Beside them, while an account shares product usage, Harness keeps:

- a row for each account, computer and UTC day, only for computers that have had a dial, kept 10 weeks;
- a record of each dial, kept until 13 months after its last day: its made-up id, its model, its first and last day,
  and whether the computer had it before these counts began.

A row holds the computer's system, Harness version, agents by engine and app, what is behind the agents on the dial's
Other page (a product of a fixed list, or how one was started, such as over SSH; `unknown` for one shown before any
hook told of it), and turns as a range; and for each
dial its made-up id, model, firmware and its day's counts: connected, used, disconnects and their causes, voice messages
by outcome, length and language, rings and how soon they were answered, button presses, and taps that opened an agent
or failed to. The voice language is the one set on the dial, not one heard in the words.

A disconnect's cause is worked out on the computer once the dial is back, from why the dial says it started, how long
it has been running, and whether the computer slept (3 minutes or more): it crashed, the computer slept, it lost power,
it restarted for another reason, or it kept running and only the link was lost. Only the cause is counted, never a line
of its log or the time. A disconnect with none of these, or of an older CLI, has no known cause.

A dial's id is made up on the computer, never its serial or MAC address. Whoever has access to the database can read
them; there is no command of its own for one account. Turning
sharing off deletes both, usually at once, within a day at the latest. Deleting an account at Autonomous does not reach
Harness today, so the apps must not promise that it deletes them. "See what's shared" in Tim, on the phone and on the
web says what both hold; it does not show a person's own numbers.

## The dial's counts

The devices component counts the dial's day; the gateway sends it in its signed-in report, under the account's "Share
product usage data". Voice is counted at the backend's transcription route (`/api/voice/stt`) and its streaming socket
(`/api/voice-stream-ws`), where every dial's Talk turn and card Reply go since #5916. The names live in
`cli/src/lib/dialUsageContract.ts`, which the core's process never loads, and its byte-identical backend copy
(`backend/src/types/dialUsage.ts`). Every count is per UTC day; a computer count (`_installation_days`,
`_installations`: at most 1 a computer a day) comes first, an event or agent count beside it.

| Question | Signal | Interpretation |
| --- | --- | --- |
| Who uses a dial? | `dial_connected_installation_days`, `dial_used_installation_days` (a turn, a stroke, a tap, an answer, an app pick, a voice), `dial_first_use_installations`; `dial_used_week_installations`, `dial_used_28d_installations` | The unit is the computer, not the dial. An attach alone is not use: a dial that greets and restores its focus with no hand on it is connected, never used. The week (from UTC Monday) and fixed 28-day period flags make the review's 7- and 28-day dial-used columns distinct computers, each counted on its first use in the period: a column across two periods can count a computer twice, or miss it when that first use fell before the column; first use fires once ever a computer, so its sums are distinct computers too; connected stays computer-days. A computer that had a dial before this release spends no first use. |
| Who is outside the app? | The same names with `_outside_app_` (`dial_connected_outside_app_installation_days`, `dial_used_outside_app_installation_days`, `dial_first_use_outside_app_installations`, and the used week and 28-day flags) | Desktop not opened on this computer in the 28 days up to that day, added by the gateway as each day closes. The gateway keeps Desktop's days from this release on, so the twin reads true only 28 days after a computer's update. |
| Does a new dial work fast? | `dial_first_agent_first_<bucket>_installations` on the first connection ever, `dial_first_agent_day_<bucket>_installations` on each day's first; buckets `under_1m`, `1m_to_3m`, `3m_to_10m`, `over_10m`, `none_1h` | From a dial attached with an agent running (whichever came last) to the first agent on the dial. A measurement survives a detach. A restart of the devices loses the day's; the first connection's is taken again at the next attach, as the first connection is spent only when its measurement ends. |
| Which engines and hosts? | `dial_engine_<engine>_installation_days`, `_agents`; `dial_host_<host>_installation_days`, `_agents` | The host is the dial's own host id (`harness` for Harness's agents, `other` for the Other page); an agent in a plain terminal is under its app, also when only its parent processes name it (#6463). Read once the lookups of where the agent runs end, 5 s at most. Both came with the CLI that brings #6463, so a drop in the `other` host there, here and in the voice and tap counts by host, is this change. Distinct agents are counted within a devices' run, so a restart can count one again, at most 16 a name a day. |
| Does the dial find the agents? | `dial_hooked_<engine>_installation_days`, `dial_hooked_<engine>_<placed\|held\|other\|not_shown>`; `dial_other_app_<app>_installation_days`, `_agents` | Hooked engines only: an agent with no hook is invisible to both sides. Read at each hooked agent's first turn of the day while a dial is attached, once the lookups of where it runs end, 5 s at most, and at most 16 agents a name a day; one that left meanwhile is not counted. Before the CLI that brings #6463 it was read as the turn began, so `other`, `held` and `unknown` held agents whose place was known a moment later: a drop in them there is this change. `held` is a pane the dial does not type into by design. The Other page's app comes from the hook, or when the hook names none from the agent's parent processes on macOS, and on Windows from the program that started its shell, as a name of a fixed list. The first that fits is counted: `program` (another program runs Claude Code: `claude -p` or the Agent SDK), a product, `windows_terminal`, `vscode_fork` (Claude Code's tab in an editor on no list), `unlisted` (a bundle id or `TERM_PROGRAM` on no list), `ssh`, `codex_no_client` (Codex's daemon runs it, and it has no Codex on a terminal in its folder), `background` (no terminal), `terminal_unnamed` (a terminal that names no app: most on Linux, Alacritty and JetBrains among them; on Windows a shell Explorer started, from the Start menu, Win+R or a shortcut, in the old console or in Windows Terminal as the default terminal, which look the same), `unknown` (a lookup failed or took over 5 s, a Codex of the daemon's whose terminal is found but no one app for it, or on Windows none of these: a program on no list, an agent not started from a shell, one Node or another agent started, npm's Codex among them, or a shell whose parent is gone; `background` is never counted there). Before the CLI that brings this, Windows named only what the hook did, so most of its agents there were `unknown`: a drop in it is this change. The seven that are neither a product, `unlisted` nor `unknown` came with a later CLI than the rest of #6463. Until then their agents were in `unknown`, the editors' also in `unlisted`, and `program`'s under whatever terminal the program ran in: a drop in the older names there is this change. `program`, `ssh` and `background` are no app to support. |
| Does voice reach the agent? | `dial_voice_installation_days`, `dial_voice_<delivered\|queued\|failed\|held\|cancelled>`, `dial_voice_failed_<code>`, each by host (`dial_voice_host_<host>_…`); `dial_open_installation_days`, `dial_open_ok`, `dial_open_failed`, `dial_open_failed_<code>`, by host; `dial_open_unlisted`, by none: a tap on a card of an agent no list holds, which nothing opens and is no failed open | Delivered means the agent's turn began within 10 s, 20 s for words that went by Codex's queue (#6372; until then such a turn read `no_turn` after 10 s, so the two are not comparable), or while the words were on their way, at most 10 s before the send returned (`codex queue` and the window return after the turn began). Queued is words sent to an agent working or waiting on the person whose turn did not begin within 10 s: Claude Code holds them until its turn ends, Codex steers them into the running turn. `no_turn` is only for an agent that was not working. Words the daemon hands to a Harness agent on this computer end as the core says instead (those the Harness window routes keep the 10 s, as do other agents'), however long it takes: delivered as their turn starts, queued when typed into a running turn, `refused` when never sent (not typed, or typed and their Enter withheld), and `no_turn` only when the core cannot tell and no turn shows within 10 s after. Still unanswered after 30 min, or the oldest of more than 16 voices waiting, they are `no_turn` too; as the devices stop, they count as nothing. Earlier CLIs counted refused, long held and late words, and words into a running turn while a Harness window was open, as `no_turn`: their `no_turn` and `refused` and these are not one trend. An empty voice is failed by its cause: `no_audio` (no audio came), `too_long` (past the length cap), `too_short` (under a second, no speech in it), `silent` (a second or longer, no speech in it), `speech_no_words` (it held speech, and there were still no words after the second try, where one is made). A CLI that sends these three sends no `no_speech` and `no_words`, which the CLIs before it send by an older check: `no_speech` (the dial firmware's voice gate hears no 320 ms of loud 10 ms blocks in a row), `no_words` (the gate hears speech, the transcript has no word). The check behind them differs, so old and new are not one trend; the daily review marks the old two `(older check)`. CLIs from 0.6.85 until `no_audio`, `too_long` and `no_words` came report every empty voice as `no_speech` and a voice to a working agent as `no_turn`. A voice that answers a question, or goes to a draft, a form field or a search, is use, not voice (the devices' `other` end). `dial_voice_failed_unlisted` is a code outside the list, quoted or carried text that was gone, or a Voice pressed on a card that was gone or already being answered. |
| What does voice cost? | `voice_dial_clips`, `voice_dial_audio_s`, `voice_dial_transcribe_ms` and the same for `voice_rest_`; `voice_account_days`, `voice_account_days_over_1m`, `_over_5m`, `_over_20m` | Per account-day, at the route, which knows the account, not the computer. The dial's clips are told apart by the devices' one fixed header (`x-harness-voice-surface: dial`, no id); the rest is the phone and any older CLI, which sends none, so the dial's share reads low until computers update. A dial's clip counts only once sent: a recording under a second with no speech in it (`voiceLevel.ts`), unless it was streamed as the person spoke, is answered on the computer as nothing said (`dial_voice_failed_too_short`; `no_speech` from older CLIs) and never sent, so the dial's clips fall as computers update. The account-day buckets cover all of an account's voice through `/api/voice/stt`, dial and rest together; a Wi-Fi device's voice goes through `/api/device-ws`, outside these counts; audio is in whole seconds, each clip rounded up (an empty clip is 1 s); transcription time is in milliseconds, a total only. A clip Deepgram fails is given back to the quota and can let a later clip cross an edge again. |
| Does the dial shorten an agent's wait? | `dial_wait_used_day_installation_days`, `dial_wait_used_day_<dial\|elsewhere>_<bucket>`, `dial_wait_used_day_none`; `dial_wait_unused_day_installation_days`, `dial_wait_unused_day_elsewhere_<bucket>`, `dial_wait_unused_day_none`; buckets `under_30s`, `30s_to_2m`, `2m_to_10m`, `over_10m` | A Harness agent's question, a `waiting` or `plain` notice (not `proceeding`), or an outside agent's wait, timed to the person's answer: on the dial or elsewhere. A question an agent queued while it works is answered as its next queued question takes its row (#5520). On the dial is an answer or a tap on its agent there, or words from it, spoken or a reviewed draft, that reached the agent: a turn started within 10 s of them (20 s by Codex's queue, #6372) or while they were on their way (for words the core answers for, whenever theirs starts), or, for a notice alone, they were queued behind its turn. They answer only a wait opened by the time the person finished speaking (for a draft, pressed Send); a Voice on a card, or its draft, answers that card's wait alone, and leaves its agent's other waits to be counted where they are answered. An answer elsewhere is counted 10 s after it, in case the dial's words come, 20 s while words by Codex's queue still wait for its agent's turn. Numbers from the CLI that brings this (2026-11-30) do not compare with earlier ones, which counted a spoken answer elsewhere; nor do used-day and unused-day waits, as a day with an answer on the dial is now a used day and its elsewhere and none waits moved with it. From the CLI that brings #5598, an answer on the dial counts only once it is handed on, and once: a refused send is not an answer, so a step in its counts there is this definition change. Seen only while a dial is attached. Its times are never read as a waiting card's: a waiting card that rang is in it, beside questions, plain notices and waits, as the one count that says whether it was answered on the dial or elsewhere, and `dial_notice_waiting_*` below says whether it was answered, and how fast. The comparison is days a dial was used, or answered a wait (it can be spoken to on one UTC day and the wait end on the next), against days it was connected but not used: a computer with no dial runs no devices component. |
| Did voice go to the wrong agent? | `dial_voice_redirected_30s`, `dial_voice_interrupted_10s`, each by host | Proxies, not errors: a voice followed within 30 s by a voice to another agent, a Voice on a card being neither, as its words have one recipient, the agent that rang it; a delivered voice whose turn the person interrupts within 10 s. The interrupt covers hooked agents only (their `turn-aborted` hook); Harness's own agents' aborted turns look finished. |
| Did the dial give value? | `dial_value_installation_days`; `dial_value_ring_answered_<2m\|10m>`, `dial_value_ring_away_answered_<2m\|10m>`, `dial_value_done_away_prompted_10m`, each with its `_installation_days` flag; `dial_value_week_installations`, `dial_value_28d_installations` | A ring (a wait above, but a card the limits made quiet, or a queued question's next in place (#5520), which never rang) answered anywhere within 2 or 10 min, cumulative; the same with the agent's app not in front at the ring; a finished turn the dial rang, listed or failed with its app not in front, then the person's next prompt within 10 min. The person's prompt is the dial's own voice, or a hooked turn whose prompt hook says the person or the dial typed it; any other turn start ends the announcement uncounted, so Harness's panes and listing-only agents count only through voice, other machines' agents never. Away needs the agent's app and the app in front both known. Counts, not proof: a glance at the dial is not measured. A waiting card's wait is answered when its agent closes it, the dial's words reach its agent outside a Harness pane (a Voice on a card answers that card alone, any other words every card of that agent), or the person taps its agent on the dial while that card is the one shown, or its own row on a dial that says `needs`; never at a turn's start by itself. A plain card's is answered the same way; before the CLI that brings 2026-12-08's limits it was also answered at the person's next prompt, typed or by the dial's voice, to its Claude Code or Codex session outside Harness, at a Harness agent's next turn, whoever started it, or when a newer card replaced it. A proceeding card opens no wait. Any other end of a card is no answer. Before CLI 0.7.3 (#4679, 2026-11-30) `dial_value_ring_answered_*` and `dial_value_ring_away_answered_*` read one wait for all of an agent's cards, a waiting one too, answered at its next turn, whoever started it, at a tap or at its proceeding card; and a card went at that turn, so it kept only its own turn's end silent, where a waiting one now keeps each end silent until it goes, out of `dial_value_done_away_prompted_10m`. No `dial_value_*` number compares before and after, the flags and the week and 28-day ones with them. The period flags work as dial used's. |
| Do agents use the dial skill? | `dial_skill_<claude\|codex>_installation_days`; `dial_notice_installation_days`, `dial_notice_<claude\|codex\|other>`, each with its `_installation_days` flag; `dial_notice_<shown\|no_dial\|limited>`, `dial_notice_limited_full`; `dial_notice_<proceeding\|waiting\|plain>` | Installed is Harness's own skill file (`skills/dial/SKILL.md` with Harness's marker) found that day in a folder the dial setup or `harness device claude\|codex enable` recorded, or in the engine's default home; read after the setup's start and attach passes and at each UTC midnight, only where the devices have a listener. A notice is counted by the engine the command named (`other` when none), only once it reached the devices: with the devices not running, the command prints `no dial` and nothing is counted, and the listener's own 429 is uncounted. Reach is the devices' answer; proceeding, waiting or plain is the line's kind. A notice sent to the account's dials on other computers (#5597) is counted on its own computer alone, by that answer: `shown` once one took it, else `no_dial`, or `limited` (and `dial_notice_limited_full`) when a host's limits refused it; each dial host counts its ring as `dial_ring_wait_remote`, in the row below. `limited` is a card refused at a full limit (10 waiting and plain cards an agent, or 40 in all with none of them waiting for its agent), stored nowhere and dropping none; before the CLI that brings 2026-12-08's limits it was also the devices' timing, which now only makes a card quiet. `dial_notice_limited_full` counts each `limited` from that CLI on, so it alone is full limits across versions. A notice of the same line and whole text as an open card of its caller is that card (`shown <its id>`) and in no count. So `dial_notice_waiting` counts the asks, also those with no dial or limited; the waiting cards shown, by kind of agent, are `dial_notice_waiting_<kind>_shown` below. No name here says whether a card was answered: `dial_notice_answered_10m` and `dial_notice_present_answered_10m` ended with the CLI that brings the row below (2026-12-01). Older CLIs still send them, their rows stay until their 396-day TTL, and no review reads them. A card 24 hours old, one whose pane, or whose Claude Code process (a `/clear`, a `/resume`), has a new conversation, or one dropped at the full 40 while waiting for its agent (close reason `dropped`) counts its wait as gone; before the CLI that brings 2026-12-08's limits so did a card dropped (a sixth waiting card's oldest, or past 20 pending) and a plain one whose agent left. A waiting or plain card's wait stays open through its agent's exit or crash until the card ends (a waiting card's was gone there before the CLI that brings 2026-12-07's change); one of a caller on no list goes at a tap, which ends its wait as answered on the dial. A devices stop ends no card; a restart loses the open waits. A notice rings whoever is with its agent (2026-12-07): `dial_notice_present` and `dial_notice_present_roused`, a notice held quiet as the person was with that agent and one asked at its turn's end once they had gone, end with the CLI that brings that change, and are retired from the CLI that brings 2026-12-15's (#5489): the backend still takes them, their rows stay until their 396-day TTL, and no review reads them. A waiting card the dial's Clarify ended is `dial_notice_waiting_claude_clarified`, in the row below. A notice sent in that Clarify turn prints `not needed` and is in no count, where Clarify reached its agent at rest; a Clarify queued behind a turn (from 2026-12-03) starts one whose notices count as any. The `[device] notify` log line stays a debug line; these counts are the measure. |
| Are waiting cards answered, and how fast? | `dial_notice_waiting_<claude\|codex\|claude_pane\|codex_pane\|other>_` and: every kind `installation_days`, `shown`, `answered_<under_30s\|30s_to_2m\|2m_to_10m\|10m_to_1h\|over_1h>`; `claude` and `codex` also `unprompted`, `maybe`, `none`; `claude` also `clarified`; `claude_pane`, `codex_pane` and `other` also `unknown` (45 names) | A waiting card (`harness device notify --waiting`) counts `shown` on the day it was shown, and one outcome on the day it ended. A rate divides by the ended, every outcome of the kind added, never by `shown`, whose cards may end on a later day. `installation_days` is the computers with a card of that kind shown or ended that day. Kinds: `claude` and `codex` are sessions outside a Harness pane, `claude_pane` and `codex_pane` in one, `other` a caller that names no engine or session, all as the devices hold it when the card is shown (a pane's session they have not read yet is outside). A card is prompted once the person's own prompt to its session, typed or by the dial's words, starts after it was shown, or the dial's words reach that agent outside a Harness pane. Another session's message to Claude Code is none, nor is a prompt Claude Code submits itself in words the hook knows: a background command's or a subagent's end, a subagent's message, a hook's feedback, an idle notice. `claude` and `codex`: `answered_<time>`, its agent closed it with `--done`, prompted; `unprompted`, closed it, not prompted; `maybe`, it ended any other way (24 hours, pushed out by a newer card before the CLI that brings 2026-12-08's limits, and its agent's leaving before the CLI that brings 2026-12-07's change), prompted: the person spoke to the agent, which never said the ask was answered; also the card of an agent no list holds, ended by a tap, prompted or not; `none`, it ended any other way, not prompted. `claude` alone: `clarified`, the dial's Clarify ended it, prompted or not, with no answer: its agent was asked to ask again in its app. Panes and `other`, where Harness cannot tell who wrote a prompt: `answered_<time>`, its agent closed it, the agent's word alone; `unknown`, any other end. A card the person cleared from a dial with ✕ (close reason `ignored`, from the CLI that brings 2026-12-11's ✕) is an end its agent never answered: `maybe` or `none`, `unknown` in a pane or for `other`, as when it goes, and its wait above counts as gone; `dial_needs_ignored_card` below counts it apart. A Voice on the card that reached its agent is its `answered_<time>` whatever was heard; the dial's plain words that reached an agent outside a Harness pane are the person's prompt to it: they close none of its waiting cards and mark each prompted (before the CLI that brings this, 2026-12-07, they closed every card of that agent, each `maybe`, or `unknown` for `other`). The time is from the card's own showing to its end, by the wall clock: a sleep counts, and an end before the showing (a clock set back) is `under_30s`. At most 40 cards a computer, 10 waiting and plain ones an agent, 24 hours each: a card past them is refused, and none is dropped, but at the full 40 a new card takes the place of the oldest card waiting for its agent, which ends as any other end (before the CLI that brings 2026-12-08's limits, 20 and 5 waiting ones, the oldest dropped); after a sleep past the 24 hours a card can end late, and one its agent closes then is still `over_1h`. Where the person answered is not in these counts. Two errors pull `none` and `unprompted` opposite ways, and neither is measured. A prompt that is not the person's but reads as theirs (a cron or `/loop` prompt, another session's message to Codex, a program that types into the terminal) makes them read **lower** than they are: the card counts as prompted, and some `answered` and `maybe` are not the person's. By this alone, what they show is a lower bound. A prompt of the person's the devices never hear makes them read **higher** than they are (a session with no Harness hook, Codex's hooks not trusted, `HARNESS_DEVICE_OBSERVED=off`, one typed while the devices restart, an answer in a permission or question screen, Codex words steered into a running turn): the card counts as not prompted, and some `none` and `unprompted` are cards the person answered. By this alone, what they show is an upper bound. With both at once it is neither. Panes and `other` have neither error. A prompt about something else makes a card its agent forgets `maybe`, never `answered`, and one its agent closes after it `answered`. A session opened before CLI 0.7.3 may not know `--done`: its cards read `maybe` or `none` (`unknown` in a pane). Not every `shown` has its outcome. A card an older CLI showed counts neither, and one an older CLI wrote back after a rollback only its `shown`; a lost or unreadable card file leaves a `shown` with no outcome; a computer signed in or out between the two has one of them. A stop or an update of the devices keeps the cards, and so does the last dial's unplug, but for the proceeding card of a session only a list read for the dial holds (herdr, cmux, an app's own), which ends as if its agent left: an agent's leaving ends its proceeding card and keeps its waiting ones (from 2026-12-07) and plain ones (from 2026-12-08's limits) for the same session to come back to. Each kept counts when it ends, with a dial attached or not. A crash of the devices loses at most the last 5 s of counts and the last 1 s of changes to the cards: a prompt in that second is not remembered, a card shown in it is gone with no outcome, and one that ended in it comes back, so its end can be counted twice, at most once more. These bounds hold only while both files can be written: after a failed write (one log line, tried again at the next change) more can be lost, at a stop too. What is told before the devices' first view of the core, such as a card 24 hours old by the time they start again, is held, at most 20 counts, and counted on the day of that view (where they run in the core's process, as on Windows, at once). What comes past the 20, a `shown` or an outcome, is not counted, nor is any of it when that view says signed out, or the devices stop or crash before it. |
| Do agents keep their list? | `dial_notice_reminded`, `dial_notice_reminder_closed`, `dial_notice_reminder_rang`; `dial_notice_open_max_<1\|2_3\|4_10>` | `dial_notice_reminded` is each stop at which the devices reminded an agent of its open waiting and plain cards (the plugin's Stop hook, `docs/cli.md`): a dial attached, at least one such card, no ring and no `--done` by that agent since its turn's mark, not the second look, not a Clarify turn, and none to that agent in the last 30 minutes; the person there or not. `dial_notice_reminder_closed` is each card the agent closed with `--done` in the turn after a reminder, and `dial_notice_reminder_rang` each new card it rang there; a notice of an open card's text is none. That turn ends at the agent's next stop, its next turn's mark or its leaving, and 10 minutes after the reminder at the latest. Both are counts of cards, not of reminders: one reminder can close several, so neither over `_reminded` is a share of reminders that worked. A close counts with the dial unplugged meanwhile; a ring then answers `no dial` and is none. `dial_notice_open_max_<bucket>` is an agent's open waiting and plain cards, read at each new card shown: an agent counts once a UTC day in each bucket it reaches (1, 2 to 3, 4 to 10), at the card that reaches it, and every bucket under it too, so the buckets are cumulative: `_1` is the agents with an open card that day, and `_4_10` those past 3. Cards a returning session finds count at its next new card. Bounds: what the devices remember of reminders is in memory, at most 64 agents, so a restart can remind an agent once more and loses the turn after a reminder; `open_max` holds at most 256 agents a day, and a restart can count an agent again that day. Claude Code and Codex are not told apart. |
| Do people clear Needs you rows? | `dial_needs_ignored_<card\|wait\|pane>` | Each Needs you row a dial's ✕ cleared (a Harness Pro whose daemon names `needsIgnore`), by its kind: `card` an agent's notice, `wait` an outside agent's prompt waiting on the person, `pane` a question or a dialog in a Harness pane (#5479), or an agent's stop on its usage quota (#5343). One count a row: a second press on a row already cleared, or one from another dial, counts nothing, nor does a press on a row no longer there or one past the dial's 4 a second. A card ends `ignored`: an ignored waiting card's outcome is `maybe` or `none`, `unknown` in a pane or for `other` (`dial_notice_waiting_*` above), and its wait ends as gone, a `dial_wait_used_day_none` or `dial_wait_unused_day_none` (the wait row above). A wait, a pane question or a pane dialog is hidden from every dial until its prompt is over and stays live where it is asked; a quota stop's row goes, and the agent's next stop is a row again; nothing reaches the agent. No dial need stay attached for the count. Bounds: a count stops at 100,000 a day, as every count; a crash of the devices loses at most its last 5 s. Never an id, agent, line or app: the kind alone. |
| Which dialogs stop agents where the dial rings? | `dial_needs_dialog_<account\|trust\|sign_in\|update\|model\|bypass\|api_key\|org_settings\|held_message\|mcp_input\|resume\|credits\|auto_mode\|renderer\|daemon\|sandbox\|verify\|safety\|open_elsewhere\|other_account\|scrolled\|cut\|draft>` (23 kinds) | A Needs you row for a dialog in a Harness pane that rang a dial that says `needs` (#5479, #5622, #5623, #5653): `account` Claude Code asking which Claude account to use, `trust` a folder, MCP server or external imports trust prompt, `sign_in` an engine's sign-in, `update` Codex's update prompt, `model` Codex's model migration prompt (from the CLI that brings #5623 also its required model switch and its rate-limit nudge); Claude Code's own (#5622): `bypass` its bypass-permissions warning, `api_key` asking whether to use an API key it found, `org_settings` asking to approve the organization's managed settings, `held_message` asking whether to deliver a message another session held, `mcp_input` an MCP server's form or link asking for input, `resume` asking whether to resume a costly session, `credits` asking to switch to a model that runs on usage credits, `auto_mode` auto mode saying it can't check an action, `renderer` its fullscreen renderer offer; and Codex's own (#5623): `daemon` Codex's background server waiting on the person, its settings not this session's or a reconnect to it failed, `sandbox` Codex on Windows asking to set up its sandbox, `verify` Codex asking the person to verify it's them for a plugin's request, answered on the computer (its Verify starts a Touch ID check there); and (#5653) `safety` Codex stopped after a turn on a safety check (its safety recourse or its misalignment stop), answered on the computer; and (#5900) `open_elsewhere` Codex refusing to open the conversation another app writes, `other_account` Codex refusing one another ChatGPT account made, each where an account switch left it; and `scrolled` (#6144) Claude Code's view scrolled up over its permission or question, `cut` (#6154) a question cut at its top by a short pane, its words known to nobody, and `draft` (#6173) Claude Code's permission or question over a draft in its box, answered on the computer once the box is sent or cleared, the box's words never read into it. Once a row each time the dialog appears: a re-announce of the same open dialog counts nothing, a return after its close counts again. Never within the 5 s after the first dial attaches. The Desktop dot is not counted. Bounds: a count stops at 100,000 a day, as every count; a crash of the devices loses at most its last 5 s. Never an id, agent, line or app: the kind alone. From the CLI that brings #5479; the backend takes the names first. The nine from `bypass` on: from the CLI that brings #5622, `daemon`, `sandbox` and `verify` from the CLI that brings #5623, `safety` from the CLI that brings #5653, and `open_elsewhere` and `other_account` from the CLI that brings #5900, `scrolled` from the CLI that brings #6144, `cut` from the CLI that brings #6154, and `draft` from the CLI that brings #6173. From the CLI that brings #6016 `update` is no longer sent, as the dial no longer shows Codex's update prompt; the name stays accepted from older ones. An older backend keeps the report and drops these names alone (`withoutUnknownCounters`) until it deploys. |
| Which agents stop mid-turn with no end? | `dial_stopped_<claude\|codex>_<pane\|outside>` | Each stop the devices told as a "Stopped mid-turn" Needs you row (#5545), by engine and where: `pane` a Harness pane's Claude Code or Codex that exited mid-turn with its pane alive, a shell now; `outside` a Claude Code or Codex outside a Harness pane whose process died mid-turn (by its hooks a turn under way, no Stop held, its transcript's last read showing no end of that turn) with the interactive shell it ran in alive. One count a stop, as its row is made, whether it rang or was shown quiet: with no dial attached, or past the notify limits, it counts all the same; the same stop told again while its row is open counts nothing, and a row dropped as the oldest past the 64 kept was counted when made. Never counted: a turn the person stopped, `/clear` or `/new`, a quit at the prompt (also while the dial's `done` is held back), a pane, tab or terminal closed, a Codex session its managed server serves, whose process judged is the server, any other engine, a sub-agent's turn, an outside stop whose last read could not tell (`[observed] stop · not told`) and a pane's whose engine nothing gave. A ✕ on its row counts as `dial_needs_ignored_pane` above. It is not a ring in the `dial_ring_*` row below, even where it rang, as a failed turn on a dial older than `needs`. Never an id, agent, session, place or text: the kind alone. Bounds: a count stops at 100,000 a day, as every count; a crash of the devices loses at most its last 5 s. From the CLI that brings #5545; the backend takes the names first. |
| What ends an outside agent's wait in the 3 s check? | `dial_wait_cleared_<process\|transcript>` | Each wait of an agent outside a Harness pane, on a prompt its own hook told of, that the devices' 3 s check ended: `process` once its approved shell command started (Claude Code and Codex; a one-line command shown whole, no key masked; asked while no other prompt of its session waited; an agent in a process of its own; never Claude Code's `PowerShell` tool on Windows), `transcript` once its transcript grew past the prompt. A wait a hook ended (turn start, turn error, Codex's interrupt, session end) or whose agent left is in neither, and the `dial_wait_*` rows above count every end as before; their share says how often the process ends a card the transcript would have held. From the CLI that brings this, those waits end at the command's start, so their `dial_wait_*` times read shorter than earlier ones. Never an id, command or session: the kind alone. Bounds: a count stops at 100,000 a day, as every count; a crash of the devices loses at most its last 5 s. |
| Do queued Codex questions reach the dial? | `dial_needs_question_queued` | A Needs you row for a question an agent queued while it works (#5520) that rang a dial that says `needs`. One count a row and an agent: a re-announce of the same request, a quiet row (within the 5 s after the first dial attaches), and the next queued question of the same agent in the same turn, which comes in place, count nothing. The Desktop and the phone are not counted. Bounds: a count stops at 100,000 a day, as every count; a crash of the devices loses at most its last 5 s. Never an id, agent, words, engine or version: the kind alone. From the CLI that brings #5520; the backend takes the name first. |
| Which state is the Codex plugin in? | `dial_codex_plugin_<on_trusted\|too_old\|no_codex\|own_marketplace\|update_waiting\|not_trusted\|absent\|failed>_installation_days` | At the end of each dial setup pass, each Codex home the setup serves sets the flag of the state the pass left its `harness-device` plugin in (a flag already set that day changes nothing): `on_trusted`, the plugin is on, the installed folder is the carried copy, and its trust records hold its fingerprint; `too_old`, Codex answered older than 0.172.0, so nothing is installed or swapped; `no_codex`, no `codex` found for the home, as the setup looks it up, with the login shell's PATH; `own_marketplace`, the home's `openharness` marketplace is the person's own, so Harness sets nothing up; `update_waiting`, the installed copy differs and its swap waits (a live Codex, or a Codex turn); `not_trusted`, the plugin is on but its folder still differs from the carried copy after an add, so trust cannot be written; `absent`, no plugin on in the home: the person removed or turned it off, or it is not installed yet; `failed`, a step failed: an add or update that failed for another reason than Harness's own `codex` command running, the record full or unwritable, or a trust write that failed for another reason than the folder differing. A trust write that fails is `failed` unless the folder differs, and `not_trusted` is only a folder that still differs after an add. A home skipped after an earlier home stopped the pass (no `codex`, or one too old) gets that stop's state. A home while Codex is not wanted on this computer, or that is not known, and a home whose folder is gone, set no flag. **Read against `dial_skill_codex_installation_days`,** which the setup's passes set too, never `dial_engine_codex_installation_days`, set only on a day the dial shows a Codex agent. A computer counts in every state any of its homes was left in that day (two homes in two states, or one home that waited and was then brought current), so the states' computer-days can add up to more than the skill's. They can add up to fewer too: the passes run only at the devices' start, at a dial's attach and every minute while one is attached, while the skill's flag is also set at each UTC midnight, so a day with no pass is in the skill's count and in no state's. A home whose `config.toml` or folder could not be read, or whose pass Harness's own `codex` command held, sets no flag that pass. `update_waiting` does not say whether a live Codex or a Codex turn holds it. |
| Which Codex do they run? | `dial_codex_version_<below_min\|known\|newer\|unknown>_installation_days` | Each dial setup pass that reached a Codex home it serves, but one whose `openharness` marketplace is the person's own, sets the flag of Codex's version as the pass last read it (a flag already set that day changes nothing): `below_min`, older than 0.172.0; `known`, from 0.172.0 up to any patch of `NEWEST_VERIFIED_CODEX` (0.178.0 from the CLI that brings #5623, 0.174.0 before), the newest Codex whose hook hash was checked against Codex's source; `newer`, past it, so Harness's trust records may not match what that Codex hashes; `unknown`, no `codex` found, or a `codex --version` that failed, hung or named no version. The version is asked once per binary, by its real path and modification time, and asked again when the binary changes, or an hour after a `--version` that failed or hung; one binary serves every home, so a computer sets one flag a pass. **Read against `dial_skill_codex_installation_days`,** as the plugin states above, with the same gaps: a day with no pass is in the skill's count and in no version's, and a computer whose Codex changed that day counts in both versions. A rise in `newer` says to check the newest Codex and raise `NEWEST_VERIFIED_CODEX`; read it beside `not_trusted` and `failed` above and `dial_stop_codex_installation_days` below. `known` and `newer` move when a CLI raises `NEWEST_VERIFIED_CODEX`, so they do not compare across that CLI. |
| Does the plugin's Stop hook report? | `dial_stop_<claude\|codex>_installation_days`, `dial_stop_<claude\|codex>`, `dial_stop_<claude\|codex>_ask`, `dial_stop_<claude\|codex>_ask_rang` | For each engine `<e>`, `dial_stop_<e>_installation_days` is 1 a computer a day: a stop was heard; `dial_stop_<e>` is each stop heard; `dial_stop_<e>_ask` is those whose report says `ask: true`; `dial_stop_<e>_ask_rang` is those asks whose agent ran `harness device notify` in this turn. So `_ask` less `_ask_rang` is "ended on a question and had not run notify", of the stops heard. **The flag proves** that on that computer and day a session of that engine ran Harness's Stop hook with the dial skill on in its home, outside headless runs, and the devices took its report, with or without a dial attached. For Codex that includes that the hook is trusted. **No flag proves nothing by itself:** no session that day, only headless ones, the plugin or skill off, the hook not trusted (Codex), an engine too old for Harness to set the plugin up (Claude Code before 2.1.287, Codex before 0.172.0), an older CLI, the devices not running, signed out, or a report that did not arrive. **These counts cannot tell "not trusted" from "no turn":** a computer that has the skill, and whose person used no Codex that day, has no flag either. The right denominator is the computers where that engine ran, and no count is exactly that. The nearest is `dial_hooked_<e>_installation_days`, which counts only with a dial attached and includes headless runs and sessions with the skill off, so a share of it reads low; `dial_skill_<e>_installation_days` includes computers where it did not run. **A stop is a report, not a turn.** A stop sent back (by a yes, or by another plugin's Stop hook) stops again and counts again, and that second stop never counts as an ask, even when its answer ends on a question. `_ask` over stops reads low by those. **An ask is a question mark in the answer's last 400 characters,** the second look's own test: a rhetorical one counts, a question with no mark does not. **Rang is that the agent ran `harness device notify`,** whatever came of it: shown, limited, no dial, or a proceeding notice. It is not a ring the person heard. A notice that names no session is no agent's. **`_ask_rang` reads high:** "this turn" of an agent outside a Harness pane is since the person's or the dial's last prompt to it, and another session's message does not start a new one, so an earlier ring counts again. A pane's turn is since its first card, heard only while a dial is attached: with none, its ring stays. **`_ask_rang` reads low:** a prompt the person types in the middle of a turn, a cron or a `/loop` prompt clears the ring. So does a restart of the devices, an agent that comes under another id, and 64 other agents' later rings. **Before the second look.** The ask and the ring are read as the report comes, so a ring after a yes is not in `_ask_rang`, and these are never added to `dial_nudge_*`, whose yeses are in `_ask`. **A question mark is not a need:** an offer to do more counts as an ask, and a need with no question mark is in neither. `_ask` less `_ask_rang` is too many by the first and too few by the second, and it also holds asks with no dial attached. **Codex is not compared with Claude Code.** Each is read against itself, over time. **How it is read first:** `dial_stop_codex_installation_days` over `dial_hooked_codex_installation_days`. Near 0 says the hook does not report; under about 70 % says nothing yet, for the reasons above. The same share of Claude Code is the control. **Who started the turn is not told.** A turn another session's message or a cron prompt started counts as any other. So does a turn the dial's Clarify started (Claude Code): a report of it that asks counts in `dial_stop_claude_ask` and, where Clarify reached its agent at rest, not in `_ask_rang`, as its notice is answered `not needed` and rings nothing. A session in a Harness pane counts too. **Headless by each engine's own sign:** Claude Code whose `CLAUDE_CODE_ENTRYPOINT` begins `sdk-` (`claude -p`, and an app built on its SDK) and Codex whose rollout's first line says `exec` or `mcp`. A rollout that cannot be read is taken for a real session, so a few `codex exec` stops can count. **Lost:** a stop while the devices restart or before they know the sign-in, over 16 a second on the computer, and, on Windows, one whose pipe proof does not end in the hook's 5 s. One heard past the hook's 300 ms still counts. |
| Does the second look ring? | `dial_nudge_<claude\|codex>`, `dial_nudge_<claude\|codex>_rang` | The Harness Device plugin's Stop hook asks the devices about each stop whose answer ends on a question. A yes is such a stop the devices said yes to: a dial attached, no notice rung by that agent in its turn, whoever is with it (from the CLI that brings 2026-12-15's change, #5489), and no yes to that agent in 10 minutes or since it left (an outside agent's also since the person's or the dial's last prompt to it); the agent is then asked to ring or end. Rang is a notice of that agent rung while that stop was held after the yes, at most once a yes: for an agent outside Harness, until its next stop or the hold's end (10 s quiet, 120 s at most); for a Harness agent, its continuation until that turn's end, held the same way (no card within 10 s of the yes, or of a done since, ends it; 120 s at most). A yes on a session's first stop, told done before its report came, holds nothing and can never ring, so a slow machine reads the share low. The `[device] nudge` log line stays a debug line; these counts are the measure. |
| Why did an ask get no nudge? | `dial_stop_<claude\|codex>_no_nudge_<no_dial\|rang\|clarify\|cooldown>` | Each ask the devices answered no counts once, by the first reason that held, in the answer's order: no dial attached (`no_dial`); a dial attached and its agent rang in this turn (`rang`); a Clarify turn, which never gets one (`clarify`); a yes within the once rule (`cooldown`). With `dial_nudge_<claude\|codex>` they add up to `dial_stop_<claude\|codex>_ask` each engine and day, for computers on that CLI or later. `dial_stop_<claude\|codex>_no_nudge_present`, the person with the agent, ended with the CLI that brings 2026-12-15's change (#5489): older CLIs still send it, its rows stay until their 396-day TTL, and no review reads it. `dial_stop_<claude\|codex>_ask_rang` stays as it is (a ring with or without a dial), so `_no_nudge_rang` is at most it. |
| Do a linked computer's needs reach the dial? | `dial_remote_row_<wait\|question\|dialog\|menu\|quota\|stopped>_<shown\|rang\|closed>`; `dial_row_post_<wait\|question\|dialog\|menu\|quota\|stopped>`, `dial_row_post_failed` | The first are counted on the computer with the dial, for each Needs you row of another computer's agent (#5683): `shown` as it first shows there, with a dial attached that draws such rows (one that says `needs`), `rang` as it rings, `closed` as it goes. The others are counted on the agent's computer: one for each row that is new or changed while the account has a dial elsewhere, however many hosts it goes to and however often, and `dial_row_post_failed` once for each host that took none of the rows in its first post after such a change, or after it came. The tries after it, a post of every row and a sync's answer count in neither. |
| Do passing states ring? | `dial_ring_wait_<harness\|hook\|remote>`, `dial_ring_wait_<harness\|hook\|remote>_cleared_5s`; `dial_ring_failed_<harness\|hook\|herdr_core\|listing\|remote\|rollout>`, `dial_ring_failed_<harness\|hook\|herdr_core\|listing\|remote\|rollout>_cleared_5s`; `dial_ring_failed_kind_<quota\|capacity\|other>`; `dial_ring_installation_days` | A ring is a wait or a failed turn the devices tell an attached dial out loud: not a quiet ask, a quiet quota row or a silent summary. A wait is a question the dial is asked: an outside agent's hook waiting on the person, a Harness pane's question, or a cloud or other machine's agent's question. A failed turn is a turn error, a failed summary that rings, or a quota stop that rings. The source is where the state came from: `harness` a Harness pane, `hook` an outside agent's hook (and the plugin's quota report for an agent outside a pane), `herdr_core` Herdr Core's listing, `listing` any other host's listing that says error, `remote` a cloud or other machine's agent, a card from another computer of the account (#5597) included, or a linked computer's Needs you row (#5683), each rung once on each dial host and never as it shows again restored, a pane question counted once, as a dial rings it (its row on a dial that says `needs`, its question frame on an older one), and a usage-limit stop with its menu and its failed turn's card, one ring a need; a computer counts only the rings of its own dials, never a row it posted for another's, `rollout` an outside Codex's turn whose error its rollout told (Codex runs no hook for such a turn). The kind is `quota` when a quota stop came for that turn, `capacity` when its text says the model is at capacity, else `other`. Cleared within 5 s: the state went away on its own within 5 s of the ring (the wait's question closed, or the agent's next turn started or its listed state left error), with nothing of the person's in between: no answer, Reply, voice, words, tap or prompt to that agent, no window coming over the wait, and the person not with the agent at the ring. Each ring is counted as it settles, on that day, at most 30 s after it rang; a failed turn told twice (its error, then its quota report) is one ring. An agent that leaves before it clears counts as a ring, never cleared. `rollout` from the CLI that brings #5547 Part 2; the backend takes the names first. |
| Do they come back? | `dial_d<1\|7\|28>_returning_installations`, `dial_d<1\|7\|28>_returning_outside_app_installations` | Computers using a dial on day N and again on N+1, N+7, N+28, counted on that later day, the return day; the review rates them against day N's used computers. Mature only after the return day. |
| Do dial owners stay active? | `dial_active_installation_days`, `dial_funnel_connected_installation_days`; `dial_active_d<1\|7\|28>_returning_installations`; `dial_new_installations`, `dial_new_active_installations`, `dial_new_d<1\|7\|28>_returning_installations`; `dial_first_attach_installations` | Active is a day the dial was used (as `dial_used_installation_days`) or a notice was shown on an attached dial. The devices set the funnel's connected flag beside `dial_connected_installation_days`, so the funnel counts only CLIs that count active (from 2026-12-18). The gateway adds a return on day N+L, for a computer active on exactly that day and on day N. A new dial is a computer whose first plug-in ever (`dial_first_attach_installations`, set by the devices once ever) fell that day, on a day with the funnel's connected flag; a computer that connected a dial before the release of 2026-12-18 never counts as new; its date stays in the gateway's queue file and is never sent. `dial_notice_installation_days` stays every result but `not needed`, the Reach rows' base. |
| How many dials are active in any 7 days? | `dial_active_gap_<1\|2\|3\|4\|5\|6\|7plus>_installation_days`, beside `dial_active_installation_days` | Each active day adds one gap: the days since the computer's active day before it, `7plus` for 7 or more or none before. The count for the 7 days ending on day D is the sum, for k = 0 to 6, of day D-6+k's gaps over k: all seven names on D-6, `2` to `7plus` on D-5, and so on to `7plus` alone on D. Each computer counts once, on its first active day of the 7, and one that is off on D still counts. It can be read from the 7th full UTC day after the CLI release that has it (#6012), and holds only computers on such a CLI, so it rises as computers update. To tell whether it is complete: a day's seven gaps added up, over that day's own `dial_active_installation_days`, is the share of computers on a CLI that sends them; under about 95% on any of the 7 days, read the result as "at least". The unit is the computer, not the dial. The gateway sends the gap with its day's flag and keeps the last day counted in its queue file, never sent; sharing turned off and on, or another account, starts it again at `7plus`, so that computer can count twice in those 7 days. The daily review has no row for it. |
| How many dials are plugged in, used or not, in any 7 days? | `dial_connected_gap_<1\|2\|3\|4\|5\|6\|7plus>_installation_days`, beside `dial_connected_installation_days` | Each day a dial was plugged in, used or not, adds one gap: the days since the computer's plugged-in day before it, kept apart from its active days. The count for the 7 days ending on day D is the same sum, for k = 0 to 6, of day D-6+k's gaps over k, can be read from the same day, is checked for completeness the same way against `dial_connected_installation_days`, and has the same limits as the active count above. |

Reading the dial's counts:

- Signed in only: voice needs a sign-in, so the counted computers lean to voice users. Not all dial users.
- First connection and first use are reliable for computers whose dial attached on CLI 0.4.54 (2026-10-23) or later.
- Never an id, serial, MAC, account, machine name, window title, path, project, prompt, voice text or transcript;
  product names only from the fixed lists. No cross products: engine, host and the release and OS margins are separate
  one-way splits.
- `dial_file_unreadable_installation_days`: the gateway found the devices' file too large or misshapen, once a day.
- `dial_account_send_failed`: a send of the days by account that failed, each one.
- Each dial computer's day close sends a report for the past day, which adds `health_cli_report_late` once or twice a
  day for each.
- Testers and the team stay apart under `testing:` and `staff:` as elsewhere; voice has no channel, so the team's voice
  is under `staff:` only, and a `testing:` build's dial clips count outside the team.

## Switches between accounts

The CLI counts each switch as it ends, `account_switch_<claude|codex>_<tap|agent|auto>_<done|went_back|refused|server_refused|no_account>`,
each stop that was offered another account, `account_offered_<claude|codex>`, and each with no account left,
`account_all_limited_<claude|codex>` (#5661). A Codex switch that went back is counted once more by why (#5900),
`account_codex_went_back_<active_writer|account_check|launch>`: another app writes its conversation, another ChatGPT
account made it, or its engine ended at the launch. A switch is also one line of the computer's own log, with the same words:
`[accounts] claude switch · agent · done`, and `[accounts] codex switch · tap · went back · active_writer`. Read the middle word so:

- `tap` is the person: a button of an app or a dial, or `harness switch` at a terminal that is no agent's.
- `agent` is an agent's `harness switch` or `harness_switch`, for itself or another. Nobody was asked, so compare its
  `went_back` and `server_refused` with `tap`'s before trusting its `done`. An ask refused before it is queued (no such
  label, no room, the 10 minutes, a Codex agent) is in neither, so `agent` `refused` reads low.
- `auto` is the automatic setting, which nothing has yet.

A switch whose row says it was refused is counted once more by why, `account_switch_refused_<why>` (#5993): `busy` is an
agent at work, `asks` one that waits on the person's answer in its terminal (#6023), which `busy` held before.
`account_limit_menu_unknown` (#6023) is a menu at a usage limit that Harness has no form of
(`cli/src/cable/limitMenu.ts`), met by a switch and counted once a stop, never with its words: more than a few say that
Claude Code changed that menu.

## Account add, sign-in and remove

The daemon counts each account add, sign-in and remove as it ends, so every app that asks for one is counted alike,
once: `account_add_<claude|codex>_<ok|too_many|failed>`, `account_sign_in_<claude|codex>_<done|failed|refused|expired|cancelled|not_started|already_added>`
and `account_remove_<claude|codex>_<ok|in_use|failed>` (#5944). Read the last word so:

- Add: `ok` only when a new account was made; a retry of the same add returns that account and counts nothing.
  `too_many` is the account limit, `failed` anything else that went wrong. A request refused before any attempt
  (invalid, a refused folder, not the owner) counts nothing.
- Sign in: one count per sign-in, when it ends. `done` the engine signed in; `failed` it exited with an error or the
  redirect could not be handed back; `refused` the page was not the engine's own or none came; `expired` the 15
  minutes ran out; `cancelled` the person cancelled it or Try again replaced it; `not_started` the engine could not
  start. An account's sign-in and System default's share these names. Polls, a repeat after `done`, a read of the
  saved state, a refusal before any sign-in starts (one already running, not the owner, no such account) and a
  sign-in ended because its account was removed count nothing; one cancelled before stays `cancelled`.
- Remove: `ok` the account is gone; `in_use` an agent uses it or is switching to it; `failed` its sign-out failed or
  took too long, or anything else went wrong. A remove answered `NOT_FOUND` counts nothing: an app retries a remove
  that already worked, and a gone account's engine is not known.

Each is a name and a day's total, with no account, email, path, computer or error text. They go by the product usage
report: on the computer, per UTC day, while signed in and sharing is on, days older than 35 dropped; on the backend,
one total per day and name, kept 396 days.

## A Codex status run Harness ended

`account_status_codex_ended_by_harness` counts each `codex login status` that Harness ended because it still ran a
minute after its answer (#5995): once, as it ends, with the log line `[account] codex status ended by Harness · pid N`.
The process that ran it counts it: the accounts, the engine probe and Change agent through the core, and the gateway's
first-launch look in its own report. Read it as how often Codex hangs on its status, most likely on a keychain or
keyring prompt nobody answers. Claude Code's status run is never ended, so it has no such count; neither has a run that
ended by itself, or one Harness could not signal, which is logged `left running`. It carries no pid, account, path or
output, and goes by the same report as the counts above.

## Pictures a phone sends with a message

The gateway's process counts the pictures a phone sends with a message (#6162), in its own report:

- `message_pictures_<claude|codex>_<sent|refused|cancelled|unknown|in_prompt>`: each held message with pictures, once,
  by the message's engine and the state it ended in. A message of another engine counts nothing.
- `message_pictures_<claude|codex>_left_in_box`: such a message left in the agent's box.
- `paste_drops_refused_full`: a picture's upload refused, before any bytes, because the kept files are full.
- `paste_drops_kept_<png|jpeg|file>`: a picture kept, by its kind.
- `paste_drops_message_gone`: a message whose kept pictures were gone, refused and not passed on.
- `paste_drops_refused_unusable`: a picture's or file's upload refused, before any bytes, because the kept files' folder
  can't be used (linked, someone else's, unreadable); the gateway's log names the error's kind.

The finer reason a message ended goes only in the gateway's log line, never in a count. Each is a name and a day's
total, with no picture, file name, path, words, account or id, and goes by the same report as the counts above.

## Runtime and storage budget

Desktop/CLI health adds separate marginal totals for the numeric public release and broad OS
(`macos`, `linux`, `windows`, `other`). The two dimensions are never stored together or joined to
the optional people records. The daily report suppresses margin labels and counts below 20
collector observations; these are not 20 distinct people and this is not a claim of anonymity.
Source/dev builds send a development context that ingestion drops without writing totals or receipts.
Legacy clients without context remain separately unattributed. Mixed-release queued days use
`unknown`; immutable in-flight receipts preserve their original context. Backdated returns are
excluded from release/platform margins so a return's release cannot be mistaken for its cohort's.

`health` in `usage:daily` reports consented setup/workspace/first-work/first-response milestones,
coarse waits, request-source reconciliation, explicit composer-work D1/D7/D28 cohorts, weekly work-day
bins, process health, and collector loss/rejection/late-report signals. `hub` reports the Hub's
daily views by page and reader, entries, clicks and dwell buckets, shared links' outcomes and dwell, with fork clicks per harness view
and sign-in prompt clicks per prompt shown as numerator, denominator and ratio; a day without Hub
reports is null, not zero. These are visits and clicks, not people. Milestones describe local
app episodes, can cross UTC days, and do not establish a joined signup conversion rate. First-work
cohorts use explicit composer messages; terminal keystrokes and automatic work remain unclassified.
Weekly bins cover completed weeks from installations that report again, so non-returners can be missing.

Desktop's focused first arrival has its own population, separate from those routine app sessions.
`health_desktop_first_run_started` enrolls one consented first-arrival episode in the current app
run. `first_run_ready`, `first_run_work` and `first_run_response` count opening its harness, a live
turn on that harness and a live text response after that turn. Other harnesses, replayed history
and repeated retry clicks cannot advance it. The response also has `under_1m`, `1m_to_5m` and
`over_5m` buckets, measured from first arrival after sign-in. All stages are attributed to the
episode's start UTC day, for at most 24 hours and only while the same app run and sharing choice
remain active. The machine/agent pair stays in RAM and never enters a report.
If the account preference is still loading, enrollment waits for its initial confirmation;
work and responses before that confirmation are not collected. An opt-out discards the
pending eligibility, and preference loading never cancels the user's harness.

The daily report's `health.daily[].firstRun.responsePercent` is
`100 × first_run_response / first_run_started`. Show the numerator and denominator alongside it,
and treat an incomplete follow-up day as provisional. This is first-session activation, not
unique people, install-to-signup conversion, completed tasks or a cross-restart 24-hour cohort.
There is no historical baseline for these new counters. The existing `firstLaunchCohorts`
24-hour response rate remains a separate, comparable historical measure: its first measured
launches also include existing users who updated. Do not compare the two percentages directly.
Version comparisons are descriptive; small samples, rollout mix and report loss can change them.

The setup milestone now comes from a rendered setup screen or tour, rather than every readiness
probe. It still counts observed setup episodes, not deduplicated installations. Signed-out setup
totals and signed-in totals cannot be joined or subtracted to infer individual sign-in conversion.

Shared-tab invitation actions have `ui_desktop_share_invite_*` and `ui_desktop_share_accept_*`
outcomes and wait buckets. A batch invitation also counts the acknowledged `shared_invites_sent`
and `shared_invites_refused` under `health_desktop_`, by list length only. An acceptance waiting for
trust confirmation is unknown until a later confirmed action; an acknowledgement alone does not
prove the invited person worked. These are action/result counts, not unique recipients or a joined
referral funnel. No addresses, invitation ids or tab ids are reported.

These first-arrival and invitation counters wait in the bounded RAM queue until the local CLI
advertises usage vocabulary 5. Publish backend vocabulary support before the CLI and Desktop;
an older proxy must never receive names it would reject. Turning sharing off or changing accounts
discards the episode and its queued counts. A close or crash can still lose unsent counters.

Native Desktop observes main-frame/first-frame viewer loading, updater apply acknowledgements and
the next observed version, explicit versus automatic connections, and resume-to-observed-work.
Known-unlinked native Desktop retry probes do not start additional automatic connection
observations: the initial refusal remains one outcome, and an explicit Connect is measured
separately. Older releases counted every probe in the health totals. A drop across this
measurement change is not evidence that fewer people encountered linking trouble; these
counters do not count affected people. Retry suppression adds no identifiers or stored history.
The startup bucket measures launch to the first consented observation of a connected workspace,
including preference/sign-in delay. One in 60 rendered frames supplies a coarse duration bucket;
it cannot reliably detect an idle freeze. Frames of a hidden, minimised or occluded window, and the
first frame after it is shown again, are not sampled (the OS throttles them), nor is each launch's
first frame, which `app_start` already times; earlier releases sampled both. A sample of 50 ms or more
also counts its longest phase: `frame_slow_wait` (vsync to build start, the UI thread busy with
something else first), `frame_slow_build` or `frame_slow_raster`, a tie going to the earlier one; the
wait for a raster thread still busy with an earlier frame is no phase of its own. The first sample over
250 ms of each collector day also counts `frame_long_collector`, so long frames can be told broad or
concentrated against `collector_days`. These four are counted only while the latest report answer
from the local CLI named counter vocabulary 2 or later (`x-harness-usage-vocabulary`), because an
older proxy refused a whole report for one name it did not know; samples before a run's first answer
count only their duration. Error hooks pass only framework/async categories.

The backend accepts 25 `health_desktop_stall_` names first. Recording requires the later Desktop
watcher and local CLI vocabulary 12. The watcher covers visible Desktop on the local Mac.
In `usage:daily`, `health.daily[].desktopStalls` shows each UTC day's counts.

- `watchedCollectorDays` (`health_desktop_stall_watched`) counts each collector once per watched day
  in memory. Restarting Desktop, changing accounts or resetting the sharing choice can count the
  same computer again that day.
- `byPlace` counts each stall once. For each of `clipboard`, `process_start`, `file_io`, `file_sync`,
  `socket_wait`, `webview`, `text_layout`, `raster_wait`, `swift_handler`, `dart` and `other`,
  `from1sTo5s` (`health_desktop_stall_<place>_1s_to_5s`) counts stalls lasting at least one second
  and under five. `over5s` (`health_desktop_stall_<place>_over_5s`) counts stalls lasting at least
  five seconds. `events` sums all 22 buckets when the watched count is positive.
- `daysOver1s` (`health_desktop_stall_day_over_1s`) and `daysOver5s` (`health_desktop_stall_day_over_5s`)
  count watched collector-days with at least one stall reaching the respective threshold. Every
  five-second day also counts for one second. Read the two counts separately.

A positive watched count makes missing buckets and day counts zero. Without it, the report keeps
observed counts and shows `null` for missing counts and `events`. Forced quits, early startup,
hidden stalls, a missing proxy answer, sharing off and missed delivery can leave gaps. Each release
or platform margin requires at least 20 `health_desktop_collector_days` for that day, regardless
of the watched count.

Desktop RSS samples once per minute and gateway RSS/CPU once per report tick (45 to 75 seconds, a
minute on average); they describe those processes, not the whole machine or agents. Sampling adds
no core timer, process enumeration, or subprocess.

Desktop keeps its setup-sharing preference and pending opt-out booleans, plus the last sharing-enabled run's version, clean-exit/update flags, choice
revision and a local-only account-scope hash. One serialized asynchronous write plus one latest
pending value bounds disk work. It is cleared on sign-out/off and never enters a report. An unclean
run can mean a force quit or power loss, and only becomes observable if the app returns. Update
flags are best effort; the existing expected-version flag starts during download so its disk write
does not begin only at exit, and failed downloads clear it. Analytics never delays exit. Gateway work-day flags expire after 35 days;
a local yes/no marker prevents an old installation from being counted as newly activated again.
All new fields are allowlisted; no URLs, raw error strings, stack traces, device specifications,
task/session IDs or content are accepted. Feedback is voluntary and shown/answered/dismissed
counts are unlinked to the task and to the separate fixed-choice answer totals.

The daemon collector belongs to the gateway service, ordinarily a separate process. The core
forwards fixed counters with a 64 KiB optional-traffic backpressure limit, never waits for reporting,
and never wakes a service just to send measurement. Existing lifecycle broadcasts supply scalar
facts; no extra per-token observer, content reader, thread or database dependency enters the core.
Unmeasured RPCs return a shared no-op immediately. The `HARNESSD_SERVICES=none` development mode
runs services inline; it does not provide process isolation.

The gateway coalesces asynchronous disk writes, caps its local queue at 256 KiB / 35 UTC days,
and bounds in-memory turn/launch observations at 1,000 each (and the created launches' agents it
watches for a late failure, for 15 minutes each). Reports contain at most 64 counters and stay below
8 KiB. One sync runs at a time, with five-second network deadlines. The gateway reads the sharing
choice as it starts, so collection starts with it, and sends its first report a random 10 to 60
seconds later; each later tick comes a random 45 to 75 seconds after the last. Every daemon of a
release updated at the same second, and a report at start then one each minute made the fleet report
together: backend write conflicts and `USAGE_BUSY` refusals (41 and 48 on 2026-10-16). A report the
backend refuses as busy or failing (429, 5xx, a timeout) waits for a full-jitter backoff whose ceiling
doubles from two minutes to half an hour with each such refusal in a row, and never less than the
answer's Retry-After (held to the same half hour); any other answer resets it. Ticks still read the
choice meanwhile. Unknown or failed preference checks stop collection. Slow or failed reporting can
lose counts and cannot become a product dependency. A failed disk write also disables collection.

The devices keep the dial's day in `dial-usage.json` (`cli/src/cable/dialUsageFile.ts`), their one writer: fixed
names and numbers only, at most 35 UTC days and 128 KiB, older days dropped at each write, one write per 5 s at most
and none while idle or signed out. The gateway stats it at its existing report tick and parses it only when its
mtime or size changed, after a size check (`cli/src/gateway/dialUsage.ts`); it keeps only names in the vocabulary
and logs nothing of what it drops. It remembers per day what it sent and the file's series, so a restart of either
side, or a file made again, sends no flag twice. No new endpoint, sender or timer. The voice counts add to the
backend's existing totals write once a clip is transcribed, never awaited by the answer.

Beside it, the devices keep the day by account and dial in `account-usage.json` (`cli/src/cable/accountUsage.ts`),
also their one writer: each account's days under this computer's record id for it, at most 14 UTC days, 3 accounts, 4
dials a day and 512 KiB. It is kept only while `account-usage-choice.json`, which the gateway writes, names the record
signed in now and its start day has come; without that file nothing is counted, kept in memory or written. The choice
is read at most once a minute as something is counted (5 s after a read that failed), and at each write. To switch it
off, the gateway deletes the choice first and the counts after it. A dial has an id made up for the account from its
address and a secret kept in the file, so neither its address nor its serial is there. A guest's agents are not
counted, nor the end of a ring or a sent voice that began under another account than the one signed in as it ends.
No agent, email, name or hour is kept. Turns are counted with or without a dial attached, but for agents
known only from a listing that runs while one is (herdr, OpenCode).

The gateway sends them (`cli/src/gateway/accountUsage.ts`) to `POST /api/product-usage/days`, only for the account signed
in now. The settings answer it reads anyway, hourly, says whether counts by account are on. The first time it asks with no
days, at the gateway's next tick, whose moment is random, and the backend answers with the account's start day; after a
choice saved anew or another account's sign-in it asks at once, and after a refusal within half an hour. Then every six hours, from a random moment the choice file keeps, it sends the
days that changed, and only those counted from that start day. A failed send is one log line and one
`dial_account_send_failed`, and is tried again within half an hour; days refused as wrong are then sent one at a time, and
the wrong one is given up. Sharing off, the backend's switch off, or a computer that is no longer the account's removes both
files; a refused deletion is tried again each minute. A file nobody has written for a day loses its days past the fourteen,
signed in or not.

Stopping the gateway writes the collector's final, clean state synchronously before it returns
(a temporary file and a rename, at most the 256 KiB queue), and its process stops the gateway before
it closes the core's link and exits. A write still on its way cannot put an older state over it.
Earlier releases wrote the clean exit asynchronously and their process exited first, so `harness
stop`, updates, sign-in and sign-out restarts, service installs and OS logouts all counted as
`health_cli_unclean_restart` (69, then 170 on 2026-10-16, production counters). Compare that counter
by release across this change; now it counts a process that ended without stopping (a crash, a kill,
power loss, a gateway stuck before its stop could write, for the 1.5 seconds the master gives it).

Until #6462 it also counted a stop that signals every process at once, and a Ctrl-C on `harness start -f`: the
master's own signal, a moment later, cut the gateway off in the middle of its stop, or the Ctrl-C ended it before
one. A computer that shuts down or restarts is expected to signal so where neither launchd nor systemd runs the
daemon. So the counter's meaning changes at the first release with it: compare by release across it, never as
one line. On Windows nothing tells the daemon of a shutdown, and each still counts.

`health_cli_report_rejected` counts unsuccessful delivery attempts, including retries; it is not
a count of lost reports. A report that names a counter this backend does not know yet (a client a
release ahead of it) is kept without that name, never stored or echoed, and counted once as
`health_<cli|desktop|phone>_report_unknown_metric`; before, the whole report was refused and retried.
A report with no known counter left is still refused. New `health_cli_report_failure_*` counters split those attempts into fixed
invalid, too-large, authentication, rate-limit, timeout, unreachable, write-conflict, transaction,
server and other categories. A transaction failure does not by itself prove a timeout. No raw error
message, database detail, URL or unknown error code is collected. These diagnostics share the same
privacy choice and bounded queue, so a delivery outage can delay its own diagnostic counters.
Desktop now splits failed delivery attempts into the same fixed categories. A permanently invalid
or oversized packet is discarded so it cannot block newer reports; transient errors retry the
same receipt. Delayed errors after a choice or account change are discarded. A busy or failing
answer (429, 5xx, a timeout, an unreachable CLI) holds that channel's next report under the CLI's
backoff: full jitter under a ceiling that doubles from two minutes to half an hour, never before the
answer's Retry-After, which the CLI's proxy passes on; any other answer resets it. Until the Desktop
release after 2026-10-28 every refusal was sent again a minute later (165 of 272 failed Desktop
reports that morning were rate limited), and every 429 counted as `rate_limited`; a 429 for a write
conflict or a transaction now keeps that cause, as the CLI's does: compare releases separately.
The local app proxy accepts only bounded UI counts, or Desktop health/UI counts with the exact
public release, OS and channel context. It does not accept daemon counters or arbitrary context.
Like the backend, it keeps a report whose only problem is a counter name this CLI does not know yet:
the name is dropped, never forwarded or logged, and a Desktop report counts
`health_desktop_report_unknown_metric` once. Earlier CLIs refused the whole report, and the Desktop
discards a refused packet. A known name an app may not send, a bad value, or a report with no known
counter left is still refused. Every answer of that route carries `x-harness-usage-vocabulary`, the
revision of the names it forwards (2: the frame phases; 3: the Add Phone card and openings; 4: the card offered after work and after time away); a Desktop sends newer names only after reading it. The frame phases are not counted until then; the Add Phone counts wait in the queue for it, because the card shows once per computer, often before the first answer.

Desktop and phone collectors keep only fixed counters in RAM, at most 64 in-flight observations,
with at most 32 counters per report, one pending report per channel and one flush at a time.
Callbacks from product actions never await measurement I/O. Reports retry no faster than once per
minute with the same random receipt. Send/receive deadlines are five seconds; the authenticated
app transport retains its existing 15-second connect timeout. Signed-out transport uses five seconds
for all three phases. Counts expire after
yesterday; app exit loses RAM counts. Update-stage outcomes may be lost during immediate exit;
never delay an update to flush analytics. There is no persistent app identifier or local event log.

hn reports as the `tui` surface: fixed `ui_tui_*` flow and `health_tui_*` milestone counters only,
sent as one-way `product_observe` frames to this computer's daemon, which accepts them only from hn
over the owner's socket, never relays them, and adds them to its own queue under the account's
choice; those arriving before its first choice read wait in RAM (64 at most) until it is known.
hn records only while signed in: nothing observed before sign-in is kept or sent, and a sign-in,
sign-out or account change discards what is waiting, so its own sign-in is not observed. Flows are
workspace and remote connections, computer linking, viewer opening (in a browser, or its link shown
over SSH), app start, workspace ready and resume recovery, each started when it begins as on the
Desktop; milestones are workspace ready, first work and first response, once per app session, with
the Desktop's definitions. Milestones are not reset when the sharing choice changes within a session.
At most 64 observations wait in hn's RAM (a full queue drops the rest and says so once per session,
`health_tui_observation_overflow`); nothing is written to disk. Its counters travel in reports of
their own. A backend that predates `tui` refuses only those, and the daemon then drops hn's counts
until the next UTC day or its own restart, without counting a failed delivery.

The signed-out endpoint permits only setup counters. Older native clients send `consent: true`;
default-on Desktop and phone send `sharing: "default"`, accepted only when every counter is one
surface's (Desktop or phone) and never recorded as an explicit opt-in. The two request forms are mutually exclusive. The endpoint rejects auth/cookie
headers, limits bodies to 4 KiB and values to 1,000, and admits at most 120 writes/minute and four
concurrent writes per server process. No IP-based analytics or new rate-limit identity is stored.
Exhaustion drops measurement rather than affecting sign-in. Public counts remain susceptible to
fabrication; they are directional diagnostics, not trusted account acquisition metrics.

`POST /api/product-usage/hub` takes only the Hub vocabulary: no setup, app or daemon counter, and
no Hub counter through those routes. It carries a random receipt, the UTC day (today or yesterday)
and at most one of each Hub counter, 1–1,000 each, nothing else: no URL, page id, referrer, harness, creator,
search text, shared link, its key or identifier. The website's server forwards it with cookies and auth stripped; the
backend rejects auth/cookie headers, limits bodies to 4 KiB and admits at most 240 writes/minute and
four concurrent writes per server process, a budget of its own so Hub traffic cannot starve setup
or sign-in measurement. The browser skips counting under Global Privacy Control or Do Not Track; the
website's server drops a signed-in reader's counts when that account's sharing is off. A view is a
page drawn, once per navigation; an entry is the first Hub page of a tab's visit; dwell is counted
once per harness view. A shared link counts each outcome at most once per page, so an offline owner's
automatic reconnects add nothing, and its dwell runs from the first live answer until the page goes;
it counts no entry. The web app (`desktop/lib/measurement/hub_usage.dart`) sends through the same
website route, without cookies, only in a release browser build and never for a staging link or
account. The same totals can come from one visitor or many.

Both ingestion paths atomically add only UTC-day/metric totals plus an unlinked random retry receipt.
Each backend process writes its reports one batch at a time (`backend/src/lib/productUsageBatch.ts`):
reports that arrive while a batch commits go together in the next, up to 256, in one transaction that
checks each report's sharing choice, skips receipts already committed (a retry, or a second copy in
the same batch), writes the new receipts and adds the batch's summed counters and separate margins
in one Mongo update command. A process's own reports therefore never conflict on the shared daily
totals; before this, each report was a transaction of its own, and on 2026-10-28 1,000 of the CLI's
1,269 rejected reports were those write conflicts. Conflicts with another process's batch retry the
whole batch up to three times with short jitter, rechecking every sharing choice each time. No retry
starts after the first second; existing transaction deadlines still apply to each attempt. A partial
write aborts the batch's receipts and all its counts; no per-report body is stored. At most 2,048
reports wait per process, each for at most two seconds; overflow, a long wait and exhausted
conflicts return a retryable busy response with a Retry-After, and the client sends the same receipt
again later. This does not promise zero delivery failures.
The public `/api/health` response includes validated release tag/SHA coordinates so a successful
image build can be distinguished from the version actually serving requests.

Resume diagnostics add fixed conditions by request source: runtime unavailable, saved state missing,
project missing, harness missing, credentials missing, busy, changed, unconfirmed, preparation failed,
launch failed, invalid and other. These come only from known error codes, never error text or paths.
An engine of a resumed harness that did not start (ENGINE_DID_NOT_START, ENGINE_NOT_INSTALLED,
START_TIMEOUT) is a launch failure, a resume while the harness is being deleted is busy, and a request
that named no harness is invalid; earlier releases counted these as `other`.
A preparation failure also names which check refused the saved history, by request source:
`request_<source>_resume_preparation_<kind>`, where the kind is `invalid_json` (a record that is not JSON),
`foreign_session` (a first record missing or another session's), `not_owned_file` (outside the session
folders, a link, or not this user's), `changed_during` (the engine was still writing it) or `other`. Each
counts once per resume reply, beside `resume_reason_preparation_failed`. A half-written last line, which an
interrupted Codex leaves behind, no longer refuses a resume: it is kept as it is and only logged.
From CLI 0.4.3, an unconfirmed runtime counts as unknown and a concurrently changed harness as
cancelled (legacy aggregate: unknown), rather than failed. Compare releases separately across this
definition change; a lower failure rate alone is not proof the product improved.
The backend accepts a signed-in report for today and the two UTC days before it; an older one answers `EXPIRED`, adds
nothing, and the CLI and Desktop count it as `health_<surface>_report_expired`. Receipts expire 4 to 5 days after the
report day, at a random moment (36 days until 2026-10-29), and totals within 396 days through the existing Mongo TTL indexes.
No account deduplication markers or stable hashes enter these totals. People-based daily counts and
D1/D2/D3/D7 returns come from one mark per sharing person per day under an HMAC pseudonym (no time,
machine, agent, device, country or content), kept 10 days and then only as anonymous `people_*` totals;
turning sharing off deletes the person's marks at once. Weekly/monthly people counts and longer returns
are not collected from these marks. The [daily counts by account](#daily-counts-by-account) are a separate record.

## Each daily review

1. Run `cd backend && npm run usage:daily -- 14` with a read-only `DATABASE_URL` supplied through the
   environment. Keep output in ignored `.harness/usage/`; never commit credentials or production
   exports. The command prints only totals, performs no writes, and uses UTC days. Its `accounts` section adds up
   the rows by account inside the database, and reads there who shares and whose email is the team's; it prints neither.
2. Check collection coverage, missing days, unknown outcomes and participating-installation counts
   before interpreting a rate. Preserve the numerator and denominator. Today is partial; late
   reports can change earlier days. A 24-hour first check can catch friction; D7/D28 and calendar-month returns need their full follow-up windows. Missing metrics stay unknown during rollout, not evidence of zero use.
3. Pick one product problem together. Record a hypothesis, target metric, guardrails, observation
   window, release commit/time and expected result **before** implementing it. Keep fixed cohorts
   and equal-length periods; do not select a favorable window after seeing the outcome.
4. Reproduce with synthetic inputs. Profile or benchmark a fixed workload on the same machine and
   toolchain before and after. Add a regression test for the behavior and check failures recover.
   In production compare reliability and wait buckets, not captured user errors or work.
5. Review and release. Record rollout boundaries outside the analytics data; do not infer exposure
   from a global date alone. Allow enough time for adoption and the selected follow-up window.
6. Compare the report's complete seven-day windows and mature cohorts. Repeated work is not
   independent sampling. A change in client adoption or participation can change a rate without a
   product effect. With little data, record "inconclusive" and the next observation date. Keep, revise
   or revert together; do not claim causality from a before/after count.

A review record can use this compact shape (no user or task identifiers):

```text
Question / hypothesis:
Synthetic reproduction and benchmark:
Primary metric / numerator / denominator:
Guardrails: launch failures, unknown outcomes, response waits, interruptions, privacy choice
Baseline dates / follow-up dates / cohort maturity:
Released commit / UTC rollout time / overlapping changes:
Observed coverage and uncertainty:
Decision: keep | revise | revert | inconclusive
Next review date:
```

The `dial` section reads the dial's counts in day, 7-day and 28-day columns (complete UTC days, today left out),
outside the team first, the team (`staff:` and `testing:`) apart. Its first lines name its limits: signed in only,
hooked engines only. Any cell under 5 computers, and the event cells beside it, shows `"<5"`; a row with nothing is
left out. Voice comes apart: the account-day buckets, labelled all voice on the account, then the dial's and the
rest's clips and minutes, with the note that older CLIs' voice counts as the rest. Who got value from the dial
follows who used it, and a Value section after it shows the value counts, computers then events, labelled counts,
not proof. The dial-used margins by platform and release show only where the day's collector margin is 20 or more.

The `accounts` section adds up the dial's counts kept by account, in the same columns, the team apart: how many different
accounts and how much for each count, for each engine and app and for each name behind the Other page, turns, when a
dial was last connected, and new accounts back on day 1, 7 and 28. Under 5 accounts show `"<5"`, with the total beside them, and a total that would give such a cell away shows
`"hidden"`. It is a population of its own: never add it to the `dial` section. If it can't be read it is `null`, the command says
so and ends with 1, and the rest of the report stands.

The `review` output proposes investigations, not code changes or automatic deployments. Its unknown
launch refusals and its engines that did not start after a create each name their five most frequent
codes; a large `unlisted` share means a code is missing from `LAUNCH_ERROR_CODES`. Feedback
is one source of evidence; a missing response does not identify why a person stopped using Harness.

Launch codes include Windows launch and terminal-host refusals, and Git branch/worktree preparation
refusals. Older CLI releases reported these as `unlisted`; an old total cannot recover which code it
contained. Naming a refusal in a later release does not establish the cause of an earlier failure.

Setup refusals are also counted by their fixed code in separate families: `launch_failed_setup_code_<code>`
adds up to `launch_failed_setup`, `create_error_setup_code_<code>` to `create_error_setup`, and
`phone_create_error_setup_code_<code>` to `request_phone_create_error_setup`. This distinguishes missing
tmux/terminal hosts, native preparation, spawning and registration failures without sending their messages
or paths. Existing failure-kind totals and the `other`-by-code families keep their meaning. A launch's
status polls count its setup outcome once; request counters still count each create request. Older CLI
releases send no setup-by-code counts, so compare coverage by release. Deploy the backend vocabulary before
the CLI: an older backend refuses a whole report containing a new counter.

## Rollout and privacy controls

Deploy backend schema and the singleton worker first, including unique indexes and TTL indexes.
Use synthetic data to verify duplicate receipts, transaction rollback/retry, off/on revision fencing
and expiry. Then release CLI, desktop and phone together. An older backend refuses a whole report
carrying a counter it does not know (a phone page opening, a `request_phone_*` count, a phone
`sharing: "default"` setup report, a launch code, a first launch's engine, Desktop's Add Phone card or opening, a
phone's `testing` channel, which it refuses whole), so the backend always goes first. A backend
that keeps a report without the names it does not know yet drops the newer ones instead (the phone's
`first_open`, `new_account`, `joined_after_leaving` and `app_start` waits; the daemon's delete and restart
codes and message outcomes), counting `health_<surface>_report_unknown_metric` once per report: lost
counts, not lost reports, but still lost. Check that the switch saves and that reports
stop when it is off. Old clients stop contributing individual daily histories when the backend changes;
the historical reporting command will no longer be a current-usage source.

Hub counters roll out backend first, then website: an older backend has no `/api/product-usage/hub`
route and loses whatever the website sends it, and a backend that does not know a Hub counter
refuses the whole report, so a new Hub counter also ships backend first (shared-link counters: backend,
then the web app's release). Then check that a browser
with Global Privacy Control and a signed-in reader with sharing off send nothing.

The dial's counts roll out backend first. The gateway sends them in a report of their own: an older backend refuses
a report of dial names only, which the CLI drops without counting a rejection, and the next report goes. An older
backend ignores the dial's voice header; an older CLI sends none. "See what's shared" on Desktop and the phone each
name the dial and voice in one line. Turning sharing off, then on, or another account signing in takes what the file
held as sent, so nothing counted before it goes.

People counts roll out in this order: deploy the backend without `PRODUCT_USAGE_SUBJECT_KEY` (no marks
are written); release desktop, phone and CLI with the updated "See what's shared" text; then set the key
(32+ random characters, in the Helm secret). The first D1 is available two days later, D7 eight days
later. Rotating the key: delete every `product_usage_activity` document first. Losing the key while
marks live prevents deleting a person's marks when they turn sharing off.

The daily counts by account are on in the backend by default, so the CLI's release starts them: an account's first day
is the UTC day one of its computers first asks, from that moment on; after sharing was turned off or the rows were
erased, the next whole UTC day. Tim and the phone show the new text once they are
updated, and the old text until then. The conditions are on #6375.

Suggested visible release note:

> Harness now shares limited product usage counts by default to help us find broken or slow flows.
> These counts do not include your prompts, responses, code, files or project details. Turn sharing
> off for your account in Settings → Experimental → Share product usage data, or use `harness privacy off`.
> Existing opt-outs stay off. Optional feedback sends only the answer you choose.
> With sharing on, Harness also keeps which days you used it and through which app, under a
> coded ID instead of your account, for 10 days, then only as combined totals.

For the release that carries the daily counts by account:

> Usage counts are now kept with your account, not only as totals. A few people at Autonomous can read them.
> Never your prompts, code or files. Turn it off in Settings, or with `harness privacy off`.

Sharing off prevents subsequent admission of new reports and clears local queues at the next
successful preference check. An already admitted operation may finish. Combined totals cannot be
removed for one person because they have no identity link. The [backend guide](../backend/README.md#product-usage-with-an-account-wide-privacy-control)
documents queue bounds, retention, legacy deletion and the separate infrastructure checks.
