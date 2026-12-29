# One way for error lines: the program check, and PortFailure (#5378, PR 1 of 3)

Issue: #5378. Follows #5366 (`KnownLine`, PRs #5380, #5384) and #5377 (PR #5391). Builder: Builder09. The leader
stands in for the user.

## Intent

Person-facing error lines are made two ways in the CLI. The typed known lines (`lib/knownLine.ts`, #5352/#5366) write
an area's words once, in a table, chosen by a kind. Three older classes still carry free words given at each
construction and are matched with `instanceof`: `MessageError` (with `RefusedError`, `NotSentError`),
`ConnectorError` (with `GatewayError`, `SignInError`), and `PortFailure`. Code standard 1: one way to do a thing; a
second way replaces the first. #5378 folds the three into `KnownLine`, one PR per class, and a check a program runs
keeps the second way from coming back (code standard 13: code over prompts).

This PR is the first: **the check, and PortFailure's entry in it.** It lands before any fold, so that from its merge a
new free-text construction of a class not yet folded fails CI at once, and every later fold only widens it.

## Goals

1. A spec, run in CI's cli tests, that fails on:
   - a listed known-line class (`KnownLine` itself and every subclass) whose prototype does not reach `KnownLine`;
   - **a table that is not words written here:** a declaration typed `KnownLines<…>` (annotation, `as` or
     `satisfies`) whose initializer is not an object literal of string literals (a no-substitution template counts;
     a spread is allowed only of another such table by name; any `${…}`, call, identifier value or computed key
     fails); and an object literal passed straight to `lineOf`, `new KnownLine(…)` or a known-line subclass's
     `super(…)` (an inline table skips the declaration rule);
   - a direct `new KnownLine(…)` outside a subclass's constructor (a line is always an area's);
   - a new subclass of a not-yet-folded class that is not in the ratchet's list (adding it is a visible list change);
   - more free-text constructions of a not-yet-folded class than its recorded count (a down-only ratchet, per class
     name, subclasses counted under their own names), or fewer (the count must be lowered in the same PR);
   - a `PortFailure` that carries anything but `status` and `code`.
   Each failure names the file and line.
2. PortFailure's before-and-after snapshot of every line, in the PR body.
3. No line changes for a person in this PR.

## Non-goals

- Folding `ConnectorError`/`GatewayError` or `MessageError`: PRs 2 and 3, in that order, each with its own snapshot and
  each widening this check (moving its class from the ratchet to the folded list).
- A repo-wide rule on every `Error` subclass (101 outside the core) or `new Error('…')` (824): approach B, which the
  leader declined as too wide for this item.
- The core. It is not touched. `lib/sharedMachinesPort.ts` (core-listed) is read by the check, not changed.
  `lib/connectors/vaultOps.ts` (core-listed) answers `error.message` from its op catch; it is named here and left for
  PR 2 to name again (it stays as it is: the core is not touched).

## Anti-goals

- A check that passes while a person can still be shown free words through a listed class.
- A check so broad it fails on errors that never reach a person, or so brittle it fails on formatting.
- A second list of codes or lines: the tables stay the one place words are written.

## Constraints

- The core is not touched; the core never imports `knownLine` (already a spec).
- No new dependency: `typescript` is a dev dependency; `architecture.spec.ts` already walks source with
  `ts.createSourceFile`.
- Must not be slow: one parse of `cli/src` outside the core and specs, no type checker (syntax only), so it stays
  well under a second or two on CI.
- Tests run with `HARNESS_TEST_WORKERS=4` on the Mac Studio; `cli-core` is not affected (no core file changes), but it
  is run and recorded since the spec lives beside a core-adjacent file.

## Approaches (the leader picked A)

- **A. A spec scoped to this item (picked).** A folded list, a source walk refusing casts and own-message subclasses of
  listed classes, a down-only ratchet of the unfolded classes' free-text constructions. Scoped to #5378's classes;
  types do most of the work once a class is folded, the walk closes the holes types leave.
- **B. A repo-wide ratchet** on all `Error` subclasses and `new Error('…')` against a committed baseline. Declined:
  most never reach a person, and it reaches far past #5378.
- **C. An ESLint rule.** Dropped: the repo keeps such rules as specs, and it would add lint config.

## Decided

- **One PR for the check and PortFailure** (leader): PortFailure is already folded on main `e2131baf46`. #5384 words
  every shared-machine refusal from `SHARED_MACHINE_LINES` by code through `lineOf`
  (`services/sharedMachines.ts` `answerFailure`), and #5391 removed `PortFailure.message`. So its part is its snapshot
  and its entry in the check. Then ConnectorError/GatewayError, then MessageError, one PR each.
- **Branch** `refactor/5378-check`; labels `tab:Leader`, `builder:Leader/Builder09`; the CLI ships with each merged
  part.

## Design

### Where

A new spec, `cli/src/lib/knownLine.check.spec.ts` (builder's call: beside `knownLine.spec.ts`, which tests the
lines' behavior; this one tests the source). It runs in CI's cli tests (`cli-tests` shards) like every `*.spec.ts`.

### The lists (in the spec, one place)

```ts
/** Every known-line class: its prototype reaches KnownLine, and the walk guards its constructions. */
const FOLDED = { KnownLine, DeviceLine, BackendLine, AccountLine, LoginLine }  // checked by the prototype chain
/** Classes #5378 has not folded yet: their free-text constructions, counted, may only go down. */
const NOT_FOLDED = { ConnectorError: 43, GatewayError: 11, SignInError: 15, MessageError: 191, RefusedError: 2, NotSentError: 2 }
```

The counts are measured on base `e2131baf46` (outside specs; no core file constructs any of them). A count that goes
down must be lowered in the same PR (the spec fails on a stale higher number too, so the ratchet never loosens
silently: "found N, recorded M; lower it to N").

### The walk

Parse every `cli/src/**/*.ts` that is not a spec/test, not under `testing/`, and not on `architecture.coreFiles.txt`,
with `ts.createSourceFile` (syntax only). `lineOf` and `KnownLine` are matched only when imported from
`lib/knownLine.js` (other modules have their own `lineOf`), with import aliases and re-exports followed
(`lib/connectors/call.ts` re-exports `ConnectorError`).

- **Tables** (the words): every `KnownLines`-typed declaration is a literal table, as in Goals. This is the one rule
  that guards a folded class's words, so it replaces a cast rule: a cast on a **kind** (`code as AccountLineKind`,
  `lib/accountLine.ts:64`, checked by `Object.hasOwn` first) only picks a line from a literal table and cannot bring
  words in, and a status is a number `lineOf` fills only when it is an integer. So casts on the kind and status are
  allowed and the real tree passes unchanged.
- **Constructions:** `new KnownLine(…)` only as a subclass's `super(…)`; an object literal as the table argument of
  `lineOf`, `KnownLine` or a subclass's `super` fails.
- **Not folded:** each `new <C>(…)` of a class in `NOT_FOLDED` is counted under `C`. A `class X extends <C>` found
  outside the core whose name is not in `NOT_FOLDED` fails ("list it with its count"), so constructions cannot move
  into an unlisted subclass to dodge the ratchet.

**Named residual:** a function that takes a `KnownLines` parameter and is called with an inline object built
elsewhere (`dataOf(reply, someObject)`) is not traced: the walk is syntax-only. Today every such call passes a named
table (`messages/sharedTabs.ts`); the declaration rule covers those tables.

### PortFailure's entry

PortFailure is a plain object, not a class, so its entry is two assertions:

1. **Its shape:** the walk parses `lib/sharedMachinesPort.ts` (read only; core-listed) and checks the
   `PortFailure` interface's `failed` members are exactly `status` and `code`. A `message` (or any other string field)
   added back fails.
2. **Its lines:** a behavioral case: for every code in `services/sharedMachines.ts`'s `KIND_OF_CODE`, an unknown
   code and a code made of words, `answerFailure`'s `message` is one of `SHARED_MACHINE_LINES`' lines (with its
   `{status}` filled). `KIND_OF_CODE` and `answerFailure` are exported for it (builder's call: writing the codes out
   in the test would be a second list of codes, which the anti-goals forbid).

### The snapshot (PR evidence)

For PortFailure: every code the port or backend can answer, and an unknown one, with the line the Desktop is shown,
on main before #5366 (`4ff5b4a4c6`, where the backend's words passed through) and on this PR's head. Produced by a
short script run against both commits; its output (a table: code, status, before, after) goes in the PR body, and the
script text goes in a collapsed block under it (builder's call: not committed, as it is evidence for one PR; PRs 2 and
3 each make their own, since each class's lines come from different places).

### Tests first

Each check is proven to fail first on a planted case in a fixture, not on the real tree:
- fixture source strings, one per rule: a `KnownLines` table with a `${…}` value, an identifier value and a call;
  an inline table to `lineOf` and to a subclass's `super`; a direct `new KnownLine(…)`; an unlisted
  `class FooError extends MessageError`; an aliased import of `MessageError` with one extra construction; and a
  `PortFailure` with a `message` field → each a named failure with its line;
- the real tree passes.

The walk is a function over (path, text) pairs so fixtures are strings, not files on disk.

## Calls made after the builder check (for the leader to check)

1. `KnownLine` itself is guarded, and the words are guarded at the table (literal tables only), not by refusing casts:
   a cast on a kind cannot bring words in. So the real tree passes with no code change.
2. Subclasses of a not-yet-folded class are counted under their own names; an unlisted one fails.
3. `KIND_OF_CODE` and `answerFailure` are exported for the PortFailure case (no second list of codes).
4. The walk skips `testing/` (fakes with their own `lineOf`) and core files.

## Left to the builder

- Exact spec file name and helper layout.
- The exact recorded counts (measured on the base).
- The snapshot script's form.

## Named in the PR

- No line changes for a person.
- `lib/connectors/vaultOps.ts` (core-listed) answers an op's `error.message`: the core is not touched; PR 2 names it.
- The not-yet-folded counts, and that each later PR lowers its class's count to zero and moves it to `FOLDED`.
