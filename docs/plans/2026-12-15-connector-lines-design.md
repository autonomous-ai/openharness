# One way for error lines: ConnectorError, GatewayError and SignInError fold into KnownLine (#5378, PR 2 of 3)

Issue: #5378. Follows PR 1 (#5408, the known-line check, merged at `f1900d8173`). Builder: Builder09. The leader
stands in for the user and approved this design's P1 on 2026-12-14.

## Intent

The connectors area makes its person-facing error lines the old way: `ConnectorError` (with its subclasses
`GatewayError` and `SignInError`) takes free words at each of its 69 constructions. This PR folds the three into
`KnownLine`: every line comes from one area table by a kind, and the check from PR 1 moves the three classes from
its ratchet to `FOLDED`, so a free-text construction can never come back. Code standard 1: one way to do a thing.

## Goals

- `ConnectorError extends KnownLine<ConnectorLineKind>`; its words come only from `CONNECTOR_LINES`.
- `GatewayError` and `SignInError` stay subclasses of `ConnectorError` with no constructor of their own, so every
  `instanceof` use (7) keeps working.
- No free-text message parameter is left in the three classes.
- The `'invalid_grant'` message sentinel goes: the kind `grant_gone`, matched by `error.kind`.
- The check (`lib/knownLine.check.spec.ts`): the three classes leave `NOT_FOLDED` and join `FOLDED` (the ratchet keeps
  `MessageError`, `RefusedError`, `NotSentError` for PR 3).
- Every line's before and after, in the PR body.

## Non-goals

- `MessageError` (PR 3).
- The core: not touched. `lib/connectors/vaultOps.ts` (core-listed) answers an op's `error.message`; it stays as it is
  and the PR names it.
- The readers (`page.ts`, `command.ts`, `services/connectors.ts`, `connect.ts`, `rest.ts`) keep reading
  `error.message` of a `ConnectorError`: after the fold it is a table line. Changing them to `shownLine` is not needed
  for this item (builder's call: leave them, as they already branch by `instanceof`).

## Decided (leader, P1)

1. **One area table**, `CONNECTOR_LINES`, in a new `cli/src/lib/connectors/connectorLines.ts`. One table per class
   would split lines the classes share ("The sign-in was not finished in time." is said by oauth and gateway) and break
   `instanceof ConnectorError`.
2. **`ConnectorError`'s constructor:** `(kind, { status?, code? } = {})`. `status` fills a line's `{status}`
   (`KnownLine`'s one number). `code` stays a field (code-shaped, `codeOf`), for `errorKind`'s log line; it replaces the
   4 `Object.assign(new …Error(…), { code })` sites.
3. **The backend's lines** in `gateway.ts` (`BACKEND_LINES.unreachable`, `lineOf(BACKEND_LINES, 'answered', status)`)
   come into `CONNECTOR_LINES` by a spread of `BACKEND_LINES`, not copied.
4. **`grant_gone`** replaces the `'invalid_grant'` message: thrown where `oauth.ts:200`, `oauth.ts:292` and
   `gateway.ts:49` throw it; matched by `error instanceof ConnectorError && error.kind === 'grant_gone'` where
   `renew.ts:31` and `oauth.ts:297` compare the message. Its line is the one `renew.ts` then shows: "This account needs
   to be connected again in Connections." (builder's call: the kind already has a person's words, so a sentinel that
   escapes is still a real line). Review round: only a renewal's `invalid_grant` is `grant_gone`. `oauth.ts`'s
   `tokenRequest` takes the kind to tell it as, and the first sign-in's code exchange passes `sign_in_failed` ("The
   sign-in did not finish. Try again."), as a code that expired or was used is no lost grant.
5. **`rest.ts:128`** stops naming the encoding a server asked for (outside text): "This connection asked for an
   encoding this version of Harness does not know. Update Harness."
6. **`elsewhere.ts:146`, the engine's held line** (A): fixed lines per engine and case, not `engineLines.ts`'s composed
   line. The command words and the minutes drop from this path (the status pages keep them). The leader allowed keeping
   the minutes only if `KnownLine` already takes such a typed parameter; it takes one number, `{status}`, so A stands as
   written. Lines (builder may tune the wording to match `engineLines.ts`'s names):
   - `claude_busy`: "Claude Code is busy with a command. Try again in a minute."
   - `codex_busy`: "Codex is busy with a command. Try again in a minute."
   - `claude_stuck`: "Claude Code is busy with a command. If it does not end, restart this computer."
   - `codex_stuck`: "Codex is busy with a command. If it does not end, restart this computer."
   - `claude_unrecorded`: "Harness could not write its data folder, so it did not run Claude Code."
   - `codex_unrecorded`: "Harness could not write its data folder, so it did not run Codex."
   "Another" became "a": Harness's own command left running past its time holds the engine too (plan, "Where the
   design does not fit" 2). Review round: the advice still turns at `LONG_MS` as `engineLines.ts`'s line does, so a
   command held past ten minutes says `<engine>_stuck`; both use `engineLines.ts`'s `isLong`.
   The `code` field keeps `notOver`'s reason as today (`BUSY`, `STILL_RUNNING`, `RECORD_<CODE>` as code-shaped).
7. **Every other line keeps its words.** `oauth.ts:88` "The server answered {status}. Check the address." keeps its
   words with the status as the number.

## Constraints

- PR 1's check must pass on the head with the three classes in `FOLDED` and gone from `NOT_FOLDED`; a direct
  `KnownLine` subclass has its own constructor (`ConnectorError` does), the table is a literal const (spreads of named
  tables allowed), the subclasses have no constructor.
- `KnownLine`'s `message` is non-writable: nothing may set it after construction.
- Tests first at the layer of each behavior; the connectors' specs pin many of these lines today and move with them.
- Tech: TypeScript in `cli/src/lib/connectors/`, no new dependency, no core change.

## The snapshot (PR evidence)

Every construction site on main `f1900d8173` with its words, and on the head its kind and its words: a table (file,
line, before, kind, after). Made by a script over both trees (builder's call: syntax walk of the base for the literal,
and of the head for the kind, resolving the kind's words from `CONNECTOR_LINES`); not committed. Lines whose words
change are named.

## Left to the builder

- Kind names, and the order of the table.
- How tests are grouped; which existing specs change.
- The snapshot script's form.
