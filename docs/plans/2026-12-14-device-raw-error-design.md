# Outside text never becomes a device's words (#5352)

## Intent

A transcription failure puts the backend's own error words on the Harness Pro or the dial: `transcribe()` in
`cli/src/cable/cableHost.ts` reads a 200 answer with `success: false` and throws `json.error.message` as it came,
and the voice catch-all in `cable/cableSession.ts` sends any error's message to the glass. Code standards 6 and 7:
a failure has a name and a state someone can act on, and outside text (a server's, a provider's) never becomes a
message as it is. The PM made it a security fix: the fix covers every case of the same cause, and the CLI ships at
once.

A read-only sweep of `cli/src` on main (issue comment, 2026-12-14) found 15 places where backend or provider text
reaches a device or a client as it came. **This item fixes the four that reach the dial or the Pro, and the voice
log;** the PR names the other eleven, and the leader opens one follow-up item from that list (scope A, the leader).

## Goals

1. **Voice, `success: false`:** the device gets a fixed line chosen by the backend's `error.code`, never its
   `error.message`.
2. **Voice, token errors:** `transcribe()`'s `accessToken()` failures (an `AuthSessionError` whose message carries
   the backend's or SSO's text inside a terminal sentence, "run `harness login`") become a fixed device line.
3. **Cloud agents:** a Cursor, Devin or MCP refusal reaches the dial's error card and the launch detail as a fixed
   line by status, never the vendor's words.
4. **Fork:** the dial's Fork toast shows a fixed line, never a hub frame's `payload.error` text or any error's
   message.
5. **The device catch-alls** (the voice transcription catch, the voice route catch, the Fork toast) send a message only when the error carries a
   **known device line** (a small typed error the code itself made); anything else shows a fixed line, and the log
   keeps only its kind. So a future `throw new Error(<outside text>)` behind them cannot reach the glass either.
6. **Logs keep the kind, never the outside words:** the backend's code and kind are logged where the failure is
   read; the catch-alls log an unknown error's kind, not its message. The `cable: voice → error <words>` line keeps
   logging its words: after this fix every line that reaches it is the daemon's own fixed copy (Diego wanted those
   words in the log; `docs/plans/2026-11-16-cable-log-user-content-design.md` kept them).
7. A test fails first for each path, with a long, odd outside message.

## Non-goals

- The other eleven places (account gateway proxy, share invitations, machine sharing, shared tabs, experiments,
  `harness login --json`, sharing close reasons, connectors, the engine sign-in's last line, device-log errors,
  relay close codes): named in the PR, fixed in the follow-up item.
- Text the product shows on purpose: an agent's transcript, a cloud agent's own words in its conversation,
  `harness connections call` / `harness api request` output to the agent.
- Peer daemon text (another of the person's own computers, sealed end to end): a separate question.
- Firmware, the device app, the Desktop and the phone: no change; they already show what the daemon sends.

## Anti-goals

- Losing the lines that help someone act: "Sign in again on your computer to use voice", "Didn't catch that", the
  quota line, the cloud 401/403/409/429 lines, "That draft changed. Review it again." and the other fixed voice
  lines keep showing.
- A generic line where a specific known one exists.
- A log that gains response text, a token, a transcript or audio.

## Constraints

- `cli/` rules (`cli/AGENTS.md`); not in the daemon core (`cli/src/core/`): every change here is in the cable,
  device and cloud components. If a fix seems to need the core, stop and say so.
- Tests: vitest, red first, no sleeps; `HARNESS_TEST_WORKERS=4` on the shared Mac Studio. Local gate `cli-core`
  if the paths select it (`scripts/local-checks.py --list`), run with Node 24 as the leader said if Node 22's
  SQLite specs fail.
- Platforms: the daemon on macOS, Linux and Windows. Copy is short and sharp (AGENTS.md).

## Approaches (the leader chose A)

- **A, chosen: fixed lines at each source, and the two device catch-alls accept only typed known lines.** Each
  source throws a fixed line by status or code and logs only that code; the catch-alls send a message only from a
  known device line, else a fixed line plus the kind in the log.
- **B, sources only.** Smaller, but the next `throw new Error(body.x)` behind the catch-alls leaks again.
- **C, catch-alls only.** One gate, but loses the specific lines and leaves the cloud card's source text.

## Design

### The known device line

A small typed error in the cable component (e.g. `DeviceLine extends Error` with a `kind`), made only by code with
a fixed string, never from outside text. Its `kind` is a short fixed token (`sign_in`, `stt_failed`,
`voice_unavailable`, `no_speech`, `quota`, …) for the log. The existing fixed voice lines that reach the catch-all
by throw become `DeviceLine`s; the ones `reply`d directly stay as they are.

### 1–2. Voice (`cable/cableHost.ts` `transcribe()`, `transcriptionFailure()`)

- **`success: false` (200):** read `error.code` only, through the same known-code list `transcriptionFailure()`
  uses; map to its fixed lines (sign-in codes → "Sign in again on your computer to use voice"; others →
  "Transcription failed. Try again"). Log `cable: stt failed code=<known or unknown>` (no message).
- **Token errors:** wrap the two `accessToken()` calls: an `AuthSessionError` with code `INVALID_REFRESH`, `MISSING`
  or `SIGN_IN_AGAIN` → "Sign in again on your computer to use voice"; any other failure → "Voice service unavailable.
  Try again". Log the code only.
- The existing non-2xx path (`transcriptionFailure`) already maps; its lines become `DeviceLine`s.
- Check what #5349 (merged) added to this function and keep it.

### 3. Cloud agents (`cloud/bridge.ts` `refusal()`, `cloud/mcp.ts`)

- `refusal()`: keep the 401/403, 409 and 429 lines; any other status → `<Name> answered <status>.` with no vendor
  words.
- `mcp.ts` JSON-RPC error and a tool's `isError` text → one neutral line for every MCP call (start, send, poll):
  `<Name> did not answer. Try again.` Busy is classified inside `mcp.ts` from the text before it is dropped (a
  `BUSY` code), so `fo.ts`'s busy retry keeps working; the text is read to classify, never shown or logged.
- The secret mask and the 200-character cut in `cloud/service.ts` / `cloudAgents.ts` stay; they no longer carry
  vendor text from these paths.

### 4. Fork (`device/deviceLink.ts`, `services/fleetRouter.ts`, `cable/cableSession.ts`)

- `deviceLink.ts`: an unsealed `*_result` frame's `payload.error` is used only when it is a code by the log's one
  rule (`codeOrLength(x) === x`, `lib/log.ts`), else `REFUSED`; the waiter rejects with that code, never the raw
  string.
- `fleetRouter.ts`: a remote fork refusal answers `FORK_FAILED` with no `detail`, and logs the far end's code or
  length (`codeOrLength`), never its words.
- The Fork toast shows the local core's own `detail`, else "Could not fork it. Try again." (the leader's calls), and
  the `.catch` goes through the catch-all rule below.

### 5. The catch-alls (`cable/cableSession.ts`)

Three: the voice transcription catch, the voice route catch (`route_failed`, `host.route` → `routeVoiceTask`,
which reaches the backend and OpenRouter), and the Fork toast.

- Voice, both catches (`reply({ t: 'voice.error', message: (err as Error).message })`): a `DeviceLine` sends its line; anything
  else (including an abort that is not a cancel, a network `fetch failed`) sends "Voice failed. Try again." and logs
  the error's kind (its class name or a fixed token), not its message.
- Fork (`.then(result => toast(result.detail ?? result.error)).catch(err => toast(err.message))`): `result.detail`
  only when it is a known fixed line or a mapped code; the `.catch` as the voice rule, with "Could not fork it. Try
  again."

### 6. Logs

- `cable: voice → error <words>` stays: only fixed copy reaches it now. Specs and `cli/e2e/dialTerminalVoice.e2e.ts`
  that match those words keep matching.
- The catch-alls log `kind=<kind>` for an error that is not a known line. The STT failure logs its code.
- No new log line holds response text, a token, audio, a transcript or the person's words.

## Tests (each red first)

1. A 200 `success:false` with a long, odd `error.message` (e.g. 2,000 characters with a stack trace and markup):
   the device gets the fixed line; the log holds only the code/kind; the message text appears nowhere in either.
2. Each token error code, and an unknown token failure: the fixed lines.
3. Cloud: a vendor body with `detail` text on a 500 → `<Name> answered 500.`; MCP error and tool `isError` text →
   the fixed line; 401/403/409/429 keep theirs.
4. Fork: a hub `*_result` with `payload.error` = long text → the fixed line; a code → its mapped line.
5. Catch-alls: an unknown `Error('<raw text>')` thrown behind each of the three → the fixed line, and the log holds
   the kind, not the text.
7. MCP: an `isError` busy text still makes `fo.ts` retry; other MCP failures show the neutral line.
6. The existing fixed voice lines still reach the device unchanged.

## Left to the builder

- The `DeviceLine` name and file, following `docs/naming-system.md`.
- The exact kinds.
- Where the code-to-line maps live (beside `transcriptionFailure`, beside `codeFor`).

## The builder check's questions, settled (my calls, within the leader's scope A)

1. **The voice error log keeps its words.** After this fix only fixed copy reaches it. Only the catch-alls log an
   unknown error's kind, so the ~25 `voice.error` sites and their specs don't change.
2. **"The quota line" is the existing 429 line.** No new copy goes into this security fix.
3. **MCP:** one neutral line for every MCP call. Busy is classified inside `mcp.ts` before the text is dropped.
4. **The voice route catch (`route_failed`) has the same cause, so it is gated here too.**
