# One way for error lines: MessageError folds into KnownLine (#5378, PR 3 of 3)

Issue: #5378. Follows PR 1 (#5408, the known-line check) and PR 2 (#5425, the connector classes). Builder: Builder09.
The leader stands in for the user and chose A for parameters on 2026-12-15.

## Intent

The messages area (`harness send`, `harness keys`, shared tabs, files between harnesses) makes its person-facing error
lines the old way: `MessageError` (with its subclasses `RefusedError` and `NotSentError`) takes free words at each of
its 194 constructions. This PR folds the three into `KnownLine`, so every line comes from one area table by a kind.
PR 1's check moves the three classes from its ratchet to `FOLDED`, after which the ratchet is empty and goes away.
Code standard 1: one way to do a thing.

The messages lines need what the other areas did not: about 27 of them are built from parts that are not outside text
(a limit, the person's own path, a harness's name). So `KnownLine` gains typed parameters.

## Goals

- `MessageError extends KnownLine<MessageLineKind>`; its words come only from `MESSAGE_LINES`. `RefusedError` and
  `NotSentError` stay its subclasses (no constructor of their own), so every `instanceof` use (32) keeps working; the
  class keeps its `code` field, which callers and the wire branch on.
- **Typed parameters** (leader, A): a line may name `{count}`, `{wait}`, `{name}`, `{names}`, `{path}` and `{folder}`
  besides `{status}` (seven slots; `{wait}`, `{names}` and `{folder}` were added by the leader's go, plan "Leader's go" 2).
  - `{status}`, `{count}` and `{wait}` take a number: a safe integer from 0 is written as itself, anything else as `?`.
  - `{name}`, `{names}`, `{path}` and `{folder}` take only a **branded** string, `Shown`, made by **one** function, and
    `lineOf` cleans each again with `shownText` as it fills the line, so a value typed `any` brings in nothing unshown. It reuses `shownText`
    (`lib/cleanText.ts`), which already removes Unicode Cc and Cf (every bidi override and isolate is Cf), and the line
    and paragraph separators, and it caps the length (ending in `…` when cut).
  - The brand cannot be made any other way: PR 1's check refuses a cast to it (`as Shown`, `<Shown>`), and its maker is
    the only place the brand is minted.
- **Two limits** (leader):
  1. A parameter's value goes to the person's own screen only, never into a log line. The log keeps the code (and the
     kind). A program checks it (see Design).
  2. Peer or other-daemon words never become a parameter. Every construction that today passes another side's
     message (`refusal.message`, `refused.message`, `ended.message`, `frame.payload.detail`, `answer.detail`, the
     `rpc.ts` pass-through) becomes code only, worded here from the table by its code; a code the table does not know
     gets one generic line.
- The numbers from `LIMITS` reach lines through `{count}`, never written into the table, so each limit stays in one
  place.
- Every line's before and after in the PR body; the words that change are named.

## Non-goals

- The core: not touched. Anything of these the core uses stays as it is and the PR names it.
- Other areas' lines: unchanged, except that `KnownLine`'s constructor and `lineOf` take the new parameter object (the
  existing subclasses keep passing a status number, adapted mechanically).

## Anti-goals

- A parameter slot that takes any string (a second way in for free text).
- A log line that holds a person's path or a harness's name through a line.
- Another daemon's or a peer's sentence shown as if it were ours.

## Decided

1. **Parameters** (leader, A), as in Goals. One maker, one brand, one cap rule.
2. **Peer and other-daemon words** become code only, worded by our table (leader). The words a person sees change at
   those sites: named in the PR.
3. **The ratchet** in PR 1's check empties when the three classes move to `FOLDED`; with nothing left to count, the
   ratchet's code and its list are removed in this PR (nothing left behind). The rest of the check stays.

## Design

- **`lib/knownLine.ts`:**
  - `type Shown = string & { readonly __shown: unique symbol }` (or the repo's usual brand form), and one maker, e.g.
    `shown(value: unknown, max?)`, built on `shownText` plus the cap. Builder's call: the cap, likely one constant for
    names and paths (e.g. 80 characters for a name, longer for a path), decided in the plan with a reason.
    `messages/model.ts`'s `shown = shownText` and `roster.ts`'s `cleanName` keep cleaning names where they are read;
    a line's parameter takes the branded value.
  - `type Fill = { status?: number; count?: number; wait?: number; name?: Shown; names?: Shown; path?: Shown;
    folder?: Shown }` (seven slots); `lineOf(lines, kind, fill?)` and `new KnownLine(lines, kind, fill?)`. Each `{slot}`
    in a line is filled from its own field; a missing or wrong one reads `?`. `fillOf` makes another process's parts
    again by the same rules. The existing four area subclasses and `ConnectorError` pass `{ status }` (mechanical).
- **`messages/messageLines.ts`** (new): `MESSAGE_LINES: KnownLines<MessageLineKind>`, every distinct line, plus
  `SHARED_TAB_LINES` and lib/unreachable.ts's `UNREACHABLE_LINES` by spread (no copy). `MOVE_LINES` and `ROSTER_LINES`
  are gone: their lines are variant kinds of the table (`move_forbidden`, `move_not_found`, `roster_invalid_tab`).
- **`MessageError`**: `constructor(kind, { code?, ...fill })`, with `code` defaulting to the kind's code
  (`codeOfKind`). A kind in UPPER is a code and its own line; a lower kind is a variant of a code, and `CODE_OF` holds
  each variant's code, so a site names the variant alone. `code` is passed only for another program's code (a relay's,
  a backend's, a daemon's refusal). `kindOfCode(code)` words a code another computer sends by the code's own line, never
  a variant's; this computer's own daemon's unknown code reads `own_refused`.
- **The log limit, by a program:** the check (or a spec beside it) fails on a log call (`console.*`, the area's
  `log`/`deps.log`) whose arguments reach a known line's `message`; and `shownLine`'s log kind stays the kind. The plan
  picks the exact rule after reading how the messages area logs today.
- **PR 1's check:** `MessageError`, `RefusedError`, `NotSentError` join `FOLDED`; the ratchet goes; a new rule refuses
  a cast to `Shown` anywhere outside its maker.

## The snapshot (PR evidence)

Every construction site on main with its words, and on the head its kind and its words (parameters shown as their
slots): file, line, before, kind, after. The words that change are named: the peer and other-daemon sites, and any
line whose parameters change what is shown.

## Tests (leader)

- A name with a bidi override (e.g. U+202E) reaches the line without it; a name over the cap is cut and ends in `…`.
- A cast to `Shown` fails the check; a log call that reaches a line's message fails the check.
- Every peer-words site: the other side's message never appears; the line is ours by code; an unknown code gets the
  generic line.

## Left to the builder

- Kind names, table order, the cap's numbers, the exact log rule, how tests are grouped, the snapshot script's form.
