# Outside text never becomes a person's words: the other ten places (#5366)

## Intent

#5352 (PR #5365) made sure a backend's or provider's own error text never reaches the dial or the Pro. Its sweep found
eleven more places where such text reaches the Desktop, the phone or the CLI's JSON as it came, and named them. Code
standard 7: outside text is data, not a message. A person gets a known, short line; the log holds a kind or a code,
never the words. It is a security fix (the PM); the CLI releases with each merged part.

This spec covers ten of the eleven. The eleventh, experiments, is in the daemon core and is its own PR
(`fix/5366-experiments-core`): a removal only. `failed()` always answers `ACCOUNT_UNAVAILABLE`'s own line and logs the
code, with no import, table or rule; the core's gates and reviewer apply (the leader).

## Goals

1. **One rule, shared:** #5352's typed line becomes a shared `KnownLine` outside the core (approach A, the leader).
   The cable's `DeviceLine` uses it with no change of behaviour.
2. **Each of the ten** shows a fixed line, chosen by status or code, where it reaches a person. Its kind or code goes
   in the log, never its words.
3. **The engine sign-in** keeps a sign-in URL and a one-time code the person must type, checked as such: a URL on the
   engine's own host and a code of the expected form. Any other text gets a fixed line (the PM).
4. **Each change has a test that fails first,** at its own layer, using a long, odd outside text as the marker
   (2,000 characters with markup and a stack line) that must reach no reply, frame, saved file or log.

## Non-goals

- Experiments (its own PR, above).
- The device paths #5352 fixed.
- Peer daemon text (another of the person's own computers, sealed end to end).
- Text the product shows on purpose: agent transcripts; `harness connections call` and `harness api request` output to
  the agent.
- The Desktop and the phone change only where their own handling must (e.g. they show a message field the daemon now
  fills with a fixed line).

## Anti-goals

- The core imports `KnownLine` or gains a line list, a rule or a record for this (the core never imports it; it is not
  on its door list).
- A second way: a place that builds its own fixed-string scheme instead of `KnownLine`.
- Losing a line that helps someone act (e.g. "Sign in again", a 401/403/429 line that exists today).
- A log that gains response text, a token, a URL's query or user content.

## Constraints

- `cli/AGENTS.md`, the core's rules. `KnownLine` lives outside `cli/src/core/` and is not in
  `cli/src/architecture.coreFiles.txt`; the core never imports it.
- Tests: vitest, red first, no sleeps, `HARNESS_TEST_WORKERS=4`; local gate `cli-core` where the paths select it,
  with CI's Node 24 if Node 22's SQLite coverage line fails (`engines/kit/storePool.ts`).
- Platforms: the daemon on macOS, Linux and Windows. Copy is short and sharp.

## Approaches (the leader chose A)

- **A, chosen:** a shared `KnownLine` (kind + a fixed table per area) outside the core; each place throws or maps to
  one where outside text enters; where its message reaches a person only a `KnownLine`'s words pass, else the area's
  fixed line plus the kind in the log.
- **B:** fixed strings at each place, no shared type: a second way, which the issue rules out.

## Design

### The shared known line

- Move `DeviceLine`'s mechanism to a non-core module (e.g. `cli/src/lib/knownLine.ts`): a `KnownLine` error with a
  `kind`, made only from a fixed `Record<Kind, string>` (a status number at most where a line names one), and
  `shownLine(error, fallback)` told by `instanceof`. Each area keeps its own table (devices, account, sharing,
  connectors, sign-in, …) so a kind's words are written in one place.
- `cable/deviceLine.ts` becomes the device area's table on top of it, with the same exports and the same words; #5365's
  tests stay green.
- The core never imports it. A test (or the architecture spec) pins that.

### The ten places (as #5352's sweep named them; paths under `cli/src/` at #5365's base)

the issue's sweep, and the leader opens them as one follow-up item. Paths are under `cli/src/`, at `7522cf74ac`.

5. **The account gateway's proxied bodies:** `gateway/accountRoutes.ts:49-50` (`recorded`, used by `forward` at
   `:54`). A backend body reaches the Desktop's `unwrapApiResponse` as it came. **Fix:** a non-2xx body becomes
   `{ error: { code, message } }` with a fixed line by status, and the log holds the code only.
6. **Share invitations:** `sharing/owner.ts:490` (`body.error?.message || body.message`). It goes to `grants.failed`
   (`sharing/grants.ts:84`), then to `grants.json` and the Share dialog. **Fix:** a fixed line by status; log the code
   only.
7. **Machine sharing:** `lib/sharedMachinesPort.ts:97` (`text(error.message)`). It goes to
   `services/sharedMachines.ts:177`, then to the Desktop. **Fix:** a fixed line by code.
8. **Shared tabs:** `messages/sharedTabs.ts:164` (`new MessageError(error.code, String(error.message))`). It goes out
   as `detail` at `:1358`, `messages/service.ts:1075` and `:3220`. **Fix:** a fixed line by `error.code`.
   message, which reaches the Desktop. **Fix:** always `ACCOUNT_UNAVAILABLE`'s own line; log the code. This one is a
   core change, so it needs the core's own review.
10. **`harness login --json`:** `cli.ts:884`, `:905` and `:925`, and also `:625` and `:948`. Each sends
    `(err as Error).message` to the Desktop's sign-in screen. The message comes from `lib/controlPlane.ts:43`
    (`json.error?.message`) or `lib/loginCallback.ts:99` (SSO's `?error=`). **Fix:** a fixed line by `code`.
11. **Sharing close reasons:** `sharing/relay.ts:141-142` and `:169` (`reason.toString()`, `frame.payload?.reason`).
    They reach the Desktop window through `localWsServer.ts:399` and `:403-404`. **Fix:** a fixed line by close code
    (4403, 1012).
12. **The connectors gateway:** `lib/connectors/gateway.ts:50` (`envelope?.error?.message`). It becomes a
    `ConnectorError`, which reaches the Desktop's Connections through `lib/connectors/connect.ts:57` and
    `services/connectors.ts:298`. **Fix:** always `Harness answered <status>. Try again shortly.`; log the code.
13. **The engine sign-in's last line:** `lib/engineSignIn.ts:286-288`. The login process's last output line goes into
    `detail`, which the phone shows. It is shown on purpose today (a PM call). **Fix:** the PM's rule below: a checked sign-in URL or code passes, anything else gets a fixed line; log the exit code.
14. **Device-log errors:** `lib/e2ee/deviceLogSyncer.ts:941` (`detail: answer.error`), the backend's
    `devlog_append_result` error. It goes through `gateway/start.ts:548` to the Desktop, and to `cli.ts:2569`
    (`harness devices remove`). Also `deviceLogSyncer.ts:302` (`registerError`), which `lib/e2ee/deviceDisplay.ts:168`
    shows. **Fix:** a known code, else a fixed line; log the code.
15. **Relay close codes:** `gateway/tabRelay.ts:179` (`reason: reason.toString()`). It is not shown today, since
    `messages/sharedTabs.ts:1381-1387` reads only the code. Also `lib/remoteRelay.ts:934`, `:746` and `:749`, which
    reach `localWsServer.ts:489`. **Fix:** send the close code alone, with a fixed line by code.

For each: the outside words are replaced where they enter by a `KnownLine` (by status or code) and the log keeps the
code or kind; where the message reaches a person only a `KnownLine`'s words pass.

**13, the engine sign-in (the PM):** the login process's last output line passes only when it is a sign-in URL on the
engine's own host (Claude's and Codex's own sign-in hosts, `https` only, no other host; the builder reads which
hosts each engine prints today) or a one-time code of the expected form (the builder pins the form from each engine's
real output); anything else becomes `<Who> did not take it. Try again.` and the log keeps the exit code.

## Tests

One per place, red first, with the marker: the reply, frame, saved file (`grants.json` for share invitations) and log
hold no marker, and the person gets the fixed line. The engine sign-in: a real-shaped URL and code pass; a URL on another
host, a code of the wrong form and other text get the fixed line. `KnownLine`: the cable's lines unchanged; the core
does not import it.

## Left to the builder

- `KnownLine`'s file and names (`docs/naming-system.md`), the areas' tables and kinds.
- The exact copy of each fixed line, short and sharp, keeping today's specific lines where they exist.
- The PR split by area, only if the review asks.

## The leader's answers (2026-12-14, after a builder check)

1. **The engine sign-in (Q1):** host-check the page URL the phone opens (`codeUrl` from `claudeSignInPageOf`, which
   takes any `https` URL today) to Claude's own sign-in host; anything else opens no page and gets a fixed line. The
   failure detail (`lib/engineSignIn.ts:286-288`, which already strips URLs) always becomes
   `<Who> did not take it. Try again.`, with the exit code in the log. No engine prints a code for the person to
   type, so "the code stays" needs nothing here. A test shows another host refused. This replaces the "checked URL or
   code in the failure line" wording above.
2. **Core files (Q2):** no change to a core file. Item 7 is fixed at `services/sharedMachines.ts:177` (the port's
   failure mapped to a fixed line by code), not in `lib/sharedMachinesPort.ts`. Items 11 and 15 are fixed at their
   non-core producers (`sharing/relay.ts`, `lib/remoteRelay.ts`, `gateway/tabRelay.ts`). The two core sinks
   (`lib/sharedMachinesPort.ts`, `localWsServer.ts`) are named in the PR; the leader files them as a follow-up.
3. **One way (Q3):** the smaller cut. Each of the ten stops outside text where it enters the existing classes
   (`MessageError`, `ConnectorError`/`GatewayError`, `PortFailure`); the classes stay. The leader files folding them
   into `KnownLine` as its own item.
4. **Close reasons (11, 15):** the reason stays a relay code (the Desktop branches on `MACHINE_OFFLINE`,
   `NOT_YOUR_MACHINE`, `NO_PEER_LINK` and the rest); only known codes pass, anything else becomes a fixed token, and
   the Desktop's shared-harness panel shows its own line per code, not the raw reason.
5. **Share invitations already saved:** no migration. Where a stored `publicationError` is shown (`owner.ts:401`),
   anything but a known line shows the fixed line; nothing on disk is rewritten.
6. **Shared tabs (8):** mapped by `error.code` to their own lines (not one line; the sweep's line there was
   experiments').
7. **`harness login` without `--json`:** in scope (same messages to the terminal, including SSO's `?error=` text,
   which anyone can send to the localhost callback).
