# The known-line check, and PortFailure's entry (#5378, PR 1 of 3): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One spec, run in CI's cli tests, that fails on a second way to make a person-facing error line, and pins
PortFailure to a status and a code. No line changes for a person.

**Architecture:** A pure walk over `(path, text)` pairs, syntax only (`ts.createSourceFile`, no type checker), in the
spec file itself. Fixtures are strings; one case reads the real `cli/src` (outside specs, `testing/` and the core
files). The only source change is two `export`s in `services/sharedMachines.ts`.

**Tech Stack:** TypeScript, vitest, `typescript` (already a dev dependency). No new dependency.

**Spec:** `docs/plans/2026-12-15-known-line-check-design.md` (approved; its "Calls made after the builder check" 1–3
as written). Read it before any task.

## Global Constraints

- Branch `refactor/5378-check`, base main `e2131baf46`. Labels `tab:Leader`, `builder:Leader/Builder09`.
- Touch no core file (`cli/src/architecture.coreFiles.txt`). `lib/sharedMachinesPort.ts` is core-listed: read, never changed.
- The new spec imports no core-listed file for its code (only `import type` from one), so it is not a core spec and
  `architecture.coreSpecs.txt` does not change. Checked: `lib/knownLine.ts`, `cable/deviceLine.ts`,
  `lib/backendLine.ts`, `lib/accountLine.ts`, `lib/loginCallback.ts`, `services/sharedMachines.ts` and
  `testing/coreGate.ts` are not listed. Do not import `lib/log.ts` or `lib/sharedMachinesPort.ts` values.
- No new dependency. No new source file: the walk lives in the spec.
- Only source change: `export` on `KIND_OF_CODE` and `answerFailure` in `cli/src/services/sharedMachines.ts`.
- No second list of codes or lines: tests read `KIND_OF_CODE` and `SHARED_MACHINE_LINES`, never copy them.
- Paths inside the walk are relative to `cli/src` and `/`-separated (`relative(...).split(sep).join('/')`,
  `path.posix` to resolve imports), so the spec passes on Windows runners.
- No fixed sleeps. The real-tree walk measured 0.69 s for 985 files on the Mac Studio (parse and visit, node 22);
  vitest's 30 s `testTimeout` is enough, so no timeout of its own.
- Verify, from `cli/`: `export PATH=$HOME/.local/node22/bin:$PATH HARNESS_TEST_WORKERS=4`, then `npm run typecheck`
  and `npx vitest run <files>`. The final gate is `cli-core` on Node 24, which the leader runs.
- Each commit ends with the session's `Co-Authored-By` attribution line.

## The counts, measured on `e2131baf46`

Free-text constructions (`new C(…)`) outside specs/tests, `testing/` and core files, counted two ways:

| Class | grep `new C(` | AST `NewExpression` (resolved through imports) |
|---|---|---|
| MessageError | 191 | 191 |
| RefusedError | 2 | 2 |
| NotSentError | 2 | 2 |
| ConnectorError | 43 | 43 |
| GatewayError | 11 | 11 |
| SignInError | 15 | 15 |

The two agree: no construction spans a line break between the name and `(`, none lacks arguments, none sits in a
comment or a string, none is reached through a namespace (`new gateway.GatewayError`) or an alias, none is in a core
file or `testing/`, and each line holds one. The walk counts `NewExpression`s whose callee resolves (named import,
alias, namespace member, re-export, or the file's own declaration) to the class name; record the numbers above.

## The real tree against each rule, as specified

- **Tables.** 11 `KnownLines`-typed variable declarations (`cable/deviceLine.ts:11`, `lib/backendLine.ts:7`,
  `lib/accountLine.ts:17`, `lib/loginCallback.ts:42`, `lib/engineSignIn.ts:126`, `lib/e2ee/deviceLog.ts:107`,
  `messages/sharedTabLines.ts:12,32,39`, `services/sharedMachines.ts:182`, `sharing/owner.ts:69`): each an object
  literal of string literals; the two at `sharedTabLines.ts:32,39` also spread `SHARED_TAB_LINES`, a table of the
  same file. None uses `as` or `satisfies KnownLines`. **Pass.**
- **One fails as literally written:** `messages/sharedTabs.ts:165`,
  `const dataOf = (reply, lines: KnownLines<SharedTabCode> = SHARED_TAB_LINES) => …`, is a declaration typed
  `KnownLines` whose initializer is an identifier. It is a parameter: the named residual's shape (a function that
  takes a table). **Handled without a code change:** the table rule covers variable and property declarations and
  `as`/`satisfies KnownLines` expressions, never parameters. The other three `KnownLines` parameters
  (`lib/knownLine.ts:8,20`, `messages/sharedTabs.ts:284`) have no initializer. A fixture pins this (Task 1).
- **The table argument** (Task 2: a `KnownLines` table by name, or the nearest function's own `KnownLines`
  parameter; anything else fails). Checked with the rule's own resolution (nearest binding, then the import's origin):
  - `lineOf` from `lib/knownLine.js`, 10 calls:
    - (a) a table by name: `cli.ts:2574` `DEVLOG_LINES` (→ `lib/e2ee/deviceLog.ts:107`), `gateway/accountRoutes.ts:178`
      and `lib/connectors/gateway.ts:54` `BACKEND_LINES` (→ `lib/backendLine.ts:7`), `lib/engineSignIn.ts:289,349`
      `ENGINE_SIGN_IN_LINES` (same file), `services/sharedMachines.ts:204` `SHARED_MACHINE_LINES` (same file);
    - (b) the nearest function's `KnownLines` parameter: `lib/knownLine.ts:21` `lines` (KnownLine's constructor),
      `messages/sharedTabs.ts:170,171,172` `lines` (the `dataOf` arrow, `:165`).
  - `super(…)` in known-line classes, 4, all (a) in their own file: `cable/deviceLine.ts:30` `DEVICE_LINES`,
    `lib/backendLine.ts:17` `BACKEND_LINES`, `lib/accountLine.ts:54` `ACCOUNT_LINES`, `lib/loginCallback.ts:51` `LOGIN_LINES`.
  - `lineOf`s of other modules (`cable/hosts/hcClient.ts`, `lib/engineRuns.ts`, `testing/fakeHc.ts`) are not matched.
  **All 14 pass; none fails.**
- **`new KnownLine(…)`:** none outside specs. **Pass.**
- **Known-line classes:** `DeviceLine`, `BackendLine`, `AccountLine`, `LoginLine`, each `extends KnownLine` directly;
  no deeper subclass. **Pass.**
- **Subclasses of not-yet-folded classes:** `RefusedError`, `NotSentError` (`messages/rpc.ts:20,24`), `GatewayError`
  (`lib/connectors/gateway.ts:20`), `SignInError` (`lib/connectors/oauth.ts:15`): all listed. **Pass.**
- **PortFailure** (`lib/sharedMachinesPort.ts:81`): `{ failed: { status: number; code: string } }`. **Pass.**

## Review Focus

1. A table argument that only looks like a table fails: a `Record` named like a table in another file, a local
   `const T` shadowing an imported table, an outer function's `KnownLines` parameter used in a closure, a cast
   `lineOf(R as KnownLines<'a'>, …)` (Task 2 test).
2. A not-yet-folded construction through a namespace import (`new model.MessageError(…)`) or a renamed re-export
   (`export { MessageError as Oops }`) is counted under `MessageError` (Task 3 test).
3. Text that only names a class (a comment, a string `'new MessageError('`, a type annotation, `instanceof`) is not
   counted (Task 3 test).
4. A `KnownLines` parameter with a default (`lines: KnownLines<K> = SHARED_TAB_LINES`, the real
   `sharedTabs.ts:165`) passes; a spread of something that is not a table (`...OTHER`, `...make()`) fails (Task 1 test).
5. A subclass of a known-line subclass (`class TabLine extends DeviceLine`) is found and must be in `FOLDED`; another
   module's `lineOf` given an object literal (the `hcClient.ts` shape) passes (Task 2 tests).

## File map

- Create `cli/src/lib/knownLine.check.spec.ts`: the lists, the walk, the ratchet, the PortFailure shape check, their
  fixtures and the real-tree cases.
- Modify `cli/src/services/sharedMachines.ts:190` and `:200`: `export` on `KIND_OF_CODE` and `answerFailure`.
- Not committed: the PortFailure snapshot script, in the implementer's own scratch folder (Task 5).

## Tasks and dependencies

| Task | Depends on | Lands |
|---|---|---|
| 1. The walk, and the table rule | none | first |
| 2. Constructions and known-line classes | 1 (edits the walk's visitor) | after 1 |
| 3. Not-yet-folded classes: the subclass rule and the ratchet | 2 (edits the same visitor) | after 2 |
| 4. PortFailure: its shape and its lines | 1 (the spec file) | after 1, in parallel with 2–3; a cherry-pick conflict can only be the import block, the `Rule` union, `WHY` or the file's end: keep both sides |
| 5. PR evidence: the PortFailure snapshot | none (no commit) | any time; the recorded run is on the final head |

Each implementer works in their own git worktree from the landed head of what their task depends on.

---

### Task 1: The walk, and the table rule

**Files:**
- Create: `cli/src/lib/knownLine.check.spec.ts`

**Interfaces:**
- Produces (all module-level in the spec):
  - `interface Source { path: string; text: string }`, `path` relative to `cli/src`, `/`-separated.
  - `type Rule = 'table'` (Tasks 2–4 widen it: `'table-argument' | 'direct-known-line' | 'unlisted-subclass' | 'port-failure'`).
  - Inside `walk`, `tableSites: Set<string>` of `'<module>#<name>'`: every top-level `VariableDeclaration` that is a
    table site (typed `KnownLines`, or initialized by an `as`/`satisfies KnownLines` cast), across all `sources`. The
    spread check here and Task 2's table-argument rule both read it.
  - `interface Finding { at: string; rule: Rule }`, `at` is `'<path>:<line>'` (1-based line of the node's start).
  - `interface Walked { findings: Finding[]; knownLineClasses: string[]; constructions: Record<string, string[]> }`
    (Task 1 fills `findings` only; the other two start empty).
  - `function walk(sources: readonly Source[], notFolded: readonly string[]): Walked`.
  - `const WHY: Record<Rule, string>`, the message each real-tree failure prints.
  - `function realTree(): Source[]`: every `*.ts` under `cli/src` (`SRC = join(__dirname, '..')`) but `*.spec.ts`,
    `*.test.ts`, `testing/**` and the files of `readPathList(join(SRC, CORE_FILES))` (`../testing/coreGate.js`).
  - `function realWalk(): Walked`: `walk(realTree(), Object.keys(NOT_FOLDED))`, computed once and kept (Task 1
    passes `[]` until Task 3 adds `NOT_FOLDED`).
  - Inside `walk`, one helper every rule uses: `originOf(file, node) → { module: string; name: string } | null` for an
    `Identifier` or a `ns.Name` access: a named import (alias followed) resolves its specifier (`path.posix.join` of
    the importer's folder and the specifier, `.js` → `.ts`); when that module is among `sources` and re-exports the
    name (`export { a as b } from`, or `import { a }` then `export { a }`), follow it; a name the file declares itself
    is `{ module: file, name }`. `KnownLine`, `lineOf` and `KnownLines` match only at `{ module: 'lib/knownLine.ts' }`.

- [ ] **Step 1: Write the failing tests**

In `describe('the known-line check (#5378)')`:

```ts
it('a KnownLines table holds only words written here: a ${…}, an identifier, a call, a computed key, a shorthand and a spread of a non-table each fail (#5378)', () => {
  const table = (body: string): Source => ({ path: 'area/lines.ts', text:
    `import type { KnownLines } from '../lib/knownLine.js'\nimport { OTHER, make } from './other.js'\nconst x = 'w'\n` +
    `export const LINES: KnownLines<'a'> = {\n  ${body}\n}` })
  for (const body of ['a: `said ${x}`', 'a: x', 'a: make()', '[x]: \'A.\'', 'a', '...OTHER, a: \'A.\'', '...make(), a: \'A.\''])
    expect(walk([table(body)], []).findings, body).toEqual([{ at: 'area/lines.ts:4', rule: 'table' }])
  // A cast or a satisfies is a table site too, wherever it is.
  expect(walk([{ path: 'b.ts', text: "import type { KnownLines } from './lib/knownLine.js'\nconst y = 'w'\nexport const B = { a: y } satisfies KnownLines<'a'>" }], []).findings)
    .toEqual([{ at: 'b.ts:3', rule: 'table' }])
})

it('a table may spread another table by name; a KnownLines parameter, a kind cast and another module\'s KnownLines are not tables (#5378)', () => {
  // The real messages/sharedTabLines.ts and messages/sharedTabs.ts:165 shapes, the accountLine.ts:64 cast, and a
  // KnownLines type that is not lib/knownLine.ts's.
  const sources: Source[] = [
    { path: 'messages/lines.ts', text: "import type { KnownLines } from '../lib/knownLine.js'\nexport const T: KnownLines<'a' | 'b'> = { a: 'A.', b: `B {status}.` }\nexport const U: KnownLines<'a' | 'b'> = { ...T, a: 'A2.' }" },
    { path: 'messages/use.ts', text: "import { lineOf, type KnownLines } from '../lib/knownLine.js'\nimport { T } from './lines.js'\nconst dataOf = (code: string, lines: KnownLines<'a' | 'b'> = T) => lineOf(lines, code as 'a')" },
    { path: 'other/own.ts', text: "type KnownLines<K extends string> = Record<K, string>\nconst x = 'w'\nexport const V: KnownLines<'a'> = { a: x }" },
  ]
  expect(walk(sources, []).findings).toEqual([])
})

it('the real tree passes the walk (#5378)', () => {
  const { findings } = realWalk()
  expect(findings.map(({ at, rule }) => `${at}: ${WHY[rule]}`)).toEqual([])
})
```

- [ ] **Step 2: Run them to verify the first fails**

Write `walk` returning `{ findings: [], knownLineClasses: [], constructions: {} }` and `realTree`/`realWalk`, then run
`npx vitest run src/lib/knownLine.check.spec.ts`. Expected: the first test FAILS (`expected [] to deeply equal
[{ at: 'area/lines.ts:4', rule: 'table' }]`); the other two pass.

- [ ] **Step 3: Implement the table rule in `walk`**

A table site is a `VariableDeclaration` or `PropertyDeclaration` whose type is a `TypeReference` to `KnownLines`
(origin `lib/knownLine.ts`), or an `AsExpression`/`SatisfiesExpression` whose type is one. Parameters are never table
sites (the named residual). Its expression (the initializer, or the cast's operand), with parentheses and nested
casts stripped, must be an `ObjectLiteralExpression` whose every member is a `PropertyAssignment` with a non-computed
name and a `StringLiteral` or `NoSubstitutionTemplateLiteral` value, or a `SpreadAssignment` of an `Identifier` whose
origin is another table site the walk found (same file or imported). Anything else is one `{ at: <the declaration or
cast>, rule: 'table' }`; a cast that is a declaration site's own initializer is checked once, as that declaration. Two
passes: collect table sites by origin, then check spreads. `WHY.table`: `A KnownLines
table is words written here: string literals, or a spread of another table by name.`

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run src/lib/knownLine.check.spec.ts`. Expected: 3 passed.

- [ ] **Step 5: Typecheck and commit**

Run `npm run typecheck` (expected: no errors), then
`git add src/lib/knownLine.check.spec.ts && git commit -m "The known-line check: a KnownLines table is words written here (#5378)"`.

---

### Task 2: Constructions and known-line classes

**Files:**
- Modify: `cli/src/lib/knownLine.check.spec.ts`

**Interfaces:**
- Consumes: Task 1's `walk`, `originOf`, `tableSites`, `Finding`, `WHY`, `realWalk`.
- Produces: `Rule` gains `'table-argument' | 'direct-known-line'`; `Walked.knownLineClasses` (sorted names of every
  class whose `extends` resolves to `KnownLine` or to a class already found, to a fixed point); and
  `const FOLDED = { KnownLine, DeviceLine, BackendLine, AccountLine, LoginLine }`, imported from `./knownLine.js`,
  `../cable/deviceLine.js`, `./backendLine.js`, `./accountLine.js`, `./loginCallback.js`.

- [ ] **Step 1: Write the failing tests**

```ts
const LINES: Source = { path: 'area/lines.ts', text: "import type { KnownLines } from '../lib/knownLine.js'\n"
  + "export const T: KnownLines<'a'> = { a: 'A.' }\nexport const S = { a: 'S.' } satisfies KnownLines<'a'>" }
const KNOWN = "import { KnownLine, lineOf, type KnownLines } from '../lib/knownLine.js'\nimport { T, S, T as U } from './lines.js'\n"
/** The findings for one line of area/x.ts, which imports lib/knownLine.ts and area/lines.ts's two tables. */
const at = (line: string): Finding[] => walk([LINES, { path: 'area/x.ts', text: KNOWN + line }], []).findings

it.each([
  ['an object literal', "lineOf({ a: 'A.' }, 'a')"],
  ['an object literal in parentheses and cast', "lineOf(({ a: 'A.' }) as KnownLines<'a'>, 'a')"],
  ['a spread object', "lineOf({ ...T }, 'a')"],
  ['a plain Record by name', "const R: Record<'a', string> = { a: 'A.' }; lineOf(R, 'a')"],
  ['a property access', "lineOf(AREA.lines, 'a')"],
  ['a call', "lineOf(linesFor('a'), 'a')"],
  ['a parameter that is not KnownLines', "function f(lines: Record<'a', string>) { return lineOf(lines, 'a') }"],
  ['an outer function\'s KnownLines parameter', "function f(lines: KnownLines<'a'>) { return () => lineOf(lines, 'a') }"],
  ['a local name over an imported table', "function f() { const T = { a: 'A.' }; return lineOf(T, 'a') }"],
  ['a subclass\'s super with a call', "export class AreaLine extends KnownLine<'a'> { constructor() { super(linesFor(), 'a') } }"],
])('a table argument that is not a table by name or the function\'s own KnownLines parameter fails: %s (#5378)', (_shape, line) => {
  expect(at(line)).toEqual([{ at: 'area/x.ts:3', rule: 'table-argument' }])
})

it('a table and lineOf are found by where they are declared, not by their names (#5378)', () => {
  // A Record that shares a table's name, in another file.
  const y: Source = { path: 'other/y.ts', text: "import { lineOf } from '../lib/knownLine.js'\nconst T: Record<'a', string> = { a: 'A.' }\nlineOf(T, 'a')" }
  expect(walk([LINES, y], []).findings).toEqual([{ at: 'other/y.ts:3', rule: 'table-argument' }])
  // A Record cast to KnownLines: the cast is a table site holding a name (Task 1), and no table argument.
  expect(at("const R: Record<'a', string> = { a: 'A.' }; lineOf(R as KnownLines<'a'>, 'a')").map(({ rule }) => rule).sort())
    .toEqual(['table', 'table-argument'])
  // cable/hosts/hcClient.ts's own lineOf, given an object.
  expect(walk([{ path: 'cable/hc.ts', text: "const lineOf = (id: unknown, method: string, params: object) => ''\nlineOf(1, 'hello', { generation: 1 })" }], []).findings).toEqual([])
})

it.each([
  ['an imported table', "lineOf(T, 'a')"],
  ['an imported table under another name', "lineOf(U, 'a')"],
  ['a satisfies-typed table', "lineOf(S, 'a')"],
  ['a table of the same file', "const L: KnownLines<'a'> = { a: 'L.' }; lineOf(L, 'a')"],
  ['the function\'s own KnownLines parameter', "function f(lines: KnownLines<'a'>) { return lineOf(lines, 'a') }"],
  ['a defaulted KnownLines parameter (messages/sharedTabs.ts:165)', "const f = (lines: KnownLines<'a'> = T) => lineOf(lines, 'a')"],
  ['a constructor\'s KnownLines parameter (lib/knownLine.ts:21)', "class Own extends Error { constructor(lines: KnownLines<'a'>) { super(lineOf(lines, 'a')) } }"],
  ['a subclass\'s super with a table', "export class AreaLine extends KnownLine<'a'> { constructor() { super(T, 'a') } }"],
])('a table argument passes: %s (#5378)', (_shape, line) => {
  expect(at(line)).toEqual([])
})

it('a direct new KnownLine fails: a line is always an area\'s (#5378)', () => {
  expect(at("throw new KnownLine(T, 'a')")).toEqual([{ at: 'area/x.ts:3', rule: 'direct-known-line' }])
  expect(at("throw new KnownLine(AREA.lines, 'a')")).toContainEqual({ at: 'area/x.ts:3', rule: 'table-argument' })
})

it('every known-line class reaches KnownLine, and the walk finds none that FOLDED does not list (#5378)', () => {
  for (const [name, known] of Object.entries(FOLDED)) expect(known === KnownLine || known.prototype instanceof KnownLine, name).toBe(true)
  expect(realWalk().knownLineClasses).toEqual(Object.keys(FOLDED).filter((name) => name !== 'KnownLine').sort())
  // A subclass of a subclass is found too.
  const sources: Source[] = [
    { path: 'cable/deviceLine.ts', text: "import { KnownLine } from '../lib/knownLine.js'\nexport class DeviceLine extends KnownLine<'a'> {}" },
    { path: 'cable/tab.ts', text: "import { DeviceLine } from './deviceLine.js'\nexport class TabLine extends DeviceLine {}" },
  ]
  expect(walk(sources, []).knownLineClasses).toEqual(['DeviceLine', 'TabLine'])
})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/lib/knownLine.check.spec.ts`. Expected: the failing-shape cases, the found-by-declaration
case, the direct-KnownLine case and the class case FAIL (no `table-argument` or `direct-known-line` finding;
`knownLineClasses` is `[]`); the passing-shape cases pass already (they must stay green after Step 3).

- [ ] **Step 3: Implement the two rules and the class discovery in `walk`**

- `table-argument`: the first argument of a `lineOf` call, of a `new KnownLine(…)`, or of a `super(…)` inside a class
  in `knownLineClasses`. Parentheses are stripped, nothing else (a cast is not a table). It passes only when it is an
  `Identifier` whose nearest binding, found by walking up the scopes from the call as `shadowed` does in
  `src/architecture.spec.ts:613-630` (a function-like's parameters; a block's, the file's, a case clause's, a loop's
  or a catch's declarations; imports), is:
  - (b) a parameter of the nearest enclosing function-like, typed `KnownLines` (origin `lib/knownLine.ts`; optional or
    defaulted alike); or
  - (a) a file-level declaration or import whose origin (`originOf`, aliases and re-exports followed) is in
    `tableSites`.
  Anything else fails: an object literal, a spread object, a property access, a call, a cast, a `Record` by name, a
  local variable, an outer function's parameter, a parameter of another type, a missing argument. Reported at the
  call. `WHY['table-argument']`: `Pass a KnownLines table by its name, or the function's own KnownLines parameter.`
  Tables are found by where they are declared (`tableSites` holds `'<module>#<name>'`), not by their name alone, so a
  `Record` that shares a table's name in another file fails (the fixture above).
- `direct-known-line`: any `NewExpression` whose callee resolves to `KnownLine`. `WHY['direct-known-line']`:
  `A line is always an area's: make it through a KnownLine subclass.`
- Discovery runs before the rules (the `super` rule needs it): collect each class declaration's `extends` origin, then
  add classes to a fixed point. Report its names sorted.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run src/lib/knownLine.check.spec.ts`. Expected: all pass (Task 1's 3, plus 10 failing shapes, the
found-by-declaration case, 8 passing shapes, the direct-KnownLine case and the class case), the real-tree case among
them: the 10 `lineOf` calls and 4 `super` calls listed under "The real tree against each rule" pass.

- [ ] **Step 5: Typecheck and commit**

`npm run typecheck`, then `git commit -am "The known-line check: a table argument is a table by name, no bare KnownLine, every known-line class listed (#5378)"`.

---

### Task 3: Not-yet-folded classes: the subclass rule and the ratchet

**Files:**
- Modify: `cli/src/lib/knownLine.check.spec.ts`

**Interfaces:**
- Consumes: Task 1's `walk`, `originOf`, `realWalk`; Task 2's discovery pass (the same class collection serves here).
- Produces:
  - `const NOT_FOLDED = { ConnectorError: 43, GatewayError: 11, SignInError: 15, MessageError: 191, RefusedError: 2, NotSentError: 2 }`,
    with the design's comment. `realWalk()` now passes `Object.keys(NOT_FOLDED)`.
  - `Rule` gains `'unlisted-subclass'`; `Walked.constructions[C]` is every `'<path>:<line>'` of a `new` whose callee's
    origin name is `C` (named import, alias, namespace member, re-export, or the file's own class), one entry per site.
  - `function ratchet(constructions: Record<string, string[]>, recorded: Readonly<Record<string, number>>): string[]`.

- [ ] **Step 1: Write the failing tests**

```ts
const MODEL: Source = { path: 'messages/model.ts', text: 'export class MessageError extends Error {}' }

it('a subclass of a class not folded yet must be listed with its count (#5378)', () => {
  const sources = [MODEL, { path: 'messages/foo.ts', text: "import { MessageError } from './model.js'\nexport class FooError extends MessageError {}" }]
  expect(walk(sources, ['MessageError']).findings).toEqual([{ at: 'messages/foo.ts:2', rule: 'unlisted-subclass' }])
  expect(walk(sources, ['MessageError', 'FooError']).findings).toEqual([])
})

it('each not-yet-folded class is counted under its own name, through an alias, a namespace and a re-export; never a comment, a string, a type or instanceof (#5378)', () => {
  const sources: Source[] = [
    MODEL,
    { path: 'messages/rpc.ts', text: "import { MessageError } from './model.js'\nexport class RefusedError extends MessageError {}\nexport { MessageError as Oops } from './model.js'" },
    { path: 'messages/a.ts', text: [
      "import { MessageError as ME } from './model.js'", "import * as model from './model.js'", "import { Oops, RefusedError } from './rpc.js'",
      "throw new ME('A', 'one')", "throw new model.MessageError('A', 'two')", "throw new Oops('A', 'three')", "throw new RefusedError('A', 'four')",
      "// throw new MessageError('A', 'a comment')", "const said = \"new MessageError('a string')\"",
      'let e: ME | null = null', 'if (e instanceof ME) e = null',
    ].join('\n') },
  ]
  expect(walk(sources, ['MessageError', 'RefusedError']).constructions)
    .toEqual({ MessageError: ['messages/a.ts:4', 'messages/a.ts:5', 'messages/a.ts:6'], RefusedError: ['messages/a.ts:7'] })
})

it('the ratchet only goes down: one more fails with its sites, one fewer asks for the lower count (#5378)', () => {
  expect(ratchet({ MessageError: ['messages/a.ts:4'] }, { MessageError: 0 })).toEqual([
    'MessageError: found 1, recorded 0. Make the new line a known line (lib/knownLine.ts): messages/a.ts:4'])
  expect(ratchet({ MessageError: ['messages/a.ts:4'] }, { MessageError: 2 })).toEqual(['MessageError: found 1, recorded 2; lower it to 1'])
  expect(ratchet({}, { MessageError: 1 })).toEqual(['MessageError: found 0, recorded 1; lower it to 0'])
  expect(ratchet({ MessageError: ['messages/a.ts:4'] }, { MessageError: 1 })).toEqual([])
})

it('the recorded counts are the real tree\'s (#5378)', () => {
  expect(ratchet(realWalk().constructions, NOT_FOLDED)).toEqual([])
})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/lib/knownLine.check.spec.ts`. Expected: the first FAILS (no finding), the second FAILS
(`constructions` is `{}`), the third and fourth fail on `ratchet` not being defined (write `ratchet` returning `[]`
first so they fail on their assertions instead).

- [ ] **Step 3: Implement the counting, the subclass rule and `ratchet`**

- Counting: every `NewExpression` whose callee (`Identifier` or `ns.Name`) has an origin name in `notFolded`, pushed
  under that name. Type positions, comments and strings hold no `NewExpression`, so they never count.
- `unlisted-subclass`: a class whose `extends` origin name is in `notFolded` and whose own name is not. Reported at the
  class. `WHY['unlisted-subclass']`: `A subclass of a class #5378 has not folded: list it in NOT_FOLDED with its count.`
- `ratchet`: for each name in `recorded` (in its key order), with `found = constructions[name]?.length ?? 0`: more than
  recorded gives the first message above (sites joined by `, `), fewer gives the second; equal gives nothing.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run src/lib/knownLine.check.spec.ts`. Expected: all pass, Tasks 1–2's and these 4 (Task 4's too, if landed first).

- [ ] **Step 5: Typecheck and commit**

`npm run typecheck`, then `git commit -am "The known-line check: classes not folded yet may only go down (#5378)"`.

---

### Task 4: PortFailure: its shape and its lines

**Files:**
- Modify: `cli/src/services/sharedMachines.ts:190` (`const KIND_OF_CODE` → `export const KIND_OF_CODE`) and `:200`
  (`function answerFailure` → `export function answerFailure`). Nothing else in the file.
- Modify: `cli/src/lib/knownLine.check.spec.ts`

**Interfaces:**
- Consumes: Task 1's `Finding`, `Rule`, `WHY`, `SRC`.
- Produces: `Rule` gains `'port-failure'`;
  `function portFailureShape(path: string, text: string): Finding[]`, `[]` when the file holds
  `interface PortFailure` with exactly one member, `failed`, typed as a type literal with exactly `status: number` and
  `code: string`; otherwise one `{ at: '<path>:<line of the interface, or 1 when there is none>', rule: 'port-failure' }`.
  `WHY['port-failure']`: `PortFailure carries a status and a code, never words: its line is chosen by the code (services/sharedMachines.ts).`
- Imports: `{ answerFailure, KIND_OF_CODE, SHARED_MACHINE_LINES } from '../services/sharedMachines.js'`,
  `import type { PortFailure } from './sharedMachinesPort.js'` (type only: keeps the spec out of the core's specs).

- [ ] **Step 1: Write the failing tests**

```ts
it('PortFailure carries a status and a code, nothing else (#5378)', () => {
  const port = (body: string): Finding[] => portFailureShape('lib/sharedMachinesPort.ts', `\n${body}`)
  expect(port('export interface PortFailure { failed: { status: number; code: string } }')).toEqual([])
  // 4ff5b4a4c6's, before #5391 took its message away.
  for (const body of ['export interface PortFailure { failed: { status: number; code: string; message: string } }',
    'export interface PortFailure { failed: { status: number; code: string }; detail: string }',
    'export interface PortFailure { failed: { status: number; code: unknown } }', 'export type Other = 1'])
    expect(port(body), body).toEqual([{ at: `lib/sharedMachinesPort.ts:${body.startsWith('export interface') ? 2 : 1}`, rule: 'port-failure' }])
  expect(portFailureShape('lib/sharedMachinesPort.ts', readFileSync(join(SRC, 'lib', 'sharedMachinesPort.ts'), 'utf8'))).toEqual([])
})

it.each([...Object.keys(KIND_OF_CODE), 'SOMETHING_NEW', 'OUTSIDE-WORDS-5378 <b>said</b>'])(
  'a shared-machine refusal is told in a SHARED_MACHINE_LINES line, its status filled: %s (#5378)', (code) => {
    for (const status of [400, 404, 409, 502, 504]) {
      const failure: PortFailure = { failed: { status, code } }
      const { message } = answerFailure(failure, () => {})
      expect(Object.values(SHARED_MACHINE_LINES).map((line) => line.replace('{status}', String(status))), `${status} ${code}`).toContain(message)
    }
  })
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/lib/knownLine.check.spec.ts`. Expected: FAIL: `answerFailure` and `KIND_OF_CODE` are not
exported (`npm run typecheck` names both), and `portFailureShape` is not defined. Write `portFailureShape` returning
`[]` first: the four bad shapes then fail on their assertions.

- [ ] **Step 3: Export the two, and implement `portFailureShape`**

`ts.createSourceFile`, find the top-level `InterfaceDeclaration` named `PortFailure`, compare member names and type
keywords as specified. No change to `answerFailure` or `KIND_OF_CODE` but the `export` keyword; leave their comments.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run src/lib/knownLine.check.spec.ts src/services/sharedMachines.spec.ts`. Expected: all pass.

- [ ] **Step 5: Typecheck and commit**

`npm run typecheck`, then
`git add src/services/sharedMachines.ts src/lib/knownLine.check.spec.ts && git commit -m "The known-line check: PortFailure carries a code, and every refusal is a shared-machine line (#5378)"`.

---

### Task 5: PR evidence: the PortFailure snapshot (not committed)

Read-only for the repository: `git archive` reads the commit; everything is written to the implementer's scratch
folder (`$SCRATCH`, outside the repo). No worktree is added and nothing installs: the dependencies did not change
between the two commits (`git diff --stat 4ff5b4a4c6 e2131baf46 -- cli/package.json cli/package-lock.json` is empty),
so the head's `cli/node_modules` serves both trees.

**Why it runs code at both commits:** `answerFailure` at `4ff5b4a4c6` (`services/sharedMachines.ts:177`) passed the
port's `failed.message`, which the port (`lib/sharedMachinesPort.ts`) took from the backend's `error.message`. The
script drives the real service at each commit, `startSharedMachines(…).shared_machines!({ action: 'add', … })`, the
path the Desktop's request takes, so the "before" column is what the Desktop was shown, not a reading of the source.

- [ ] **Step 1: The tree at `4ff5b4a4c6`**

```bash
WT=/Users/macstudio5/harnesses/openharness-wt/5378-check
mkdir -p "$SCRATCH/before" "$SCRATCH/home"
git -C "$WT" archive 4ff5b4a4c6 cli/src cli/package.json cli/tsconfig.json | tar -x -C "$SCRATCH/before"
ln -s "$WT/cli/node_modules" "$SCRATCH/before/cli/node_modules"
```

- [ ] **Step 2: Write `$SCRATCH/portFailureSnapshot.ts`**

`portFailureSnapshot.ts <beforeCli> <afterCli>`: for each root, `await import(pathToFileURL(join(root,
'src/lib/sharedMachinesPort.ts')).href)` and the same for `src/services/sharedMachines.ts`; for each row below,
`startSharedMachines({ dataDir: join(SCRATCH, 'data'), account: { onNotice: () => () => {} } } as never,
{ port: sharedMachinesPortOf(async () => row.answer), file: join(SCRATCH, 'shared-machines.json'),
setTimer: () => ({ cancel() {} }), log: () => {}, guests: {} as never })`, then
`.shared_machines!({ action: 'add', machineId: 'ab'.repeat(16) }, { local: true, owner: true })`, and print one
markdown row: `| code | status | before message | after message |`. `startSharedMachines` reads only `core.dataDir` and
`core.account.onNotice` at both commits.

The rows (`answer` is what the core's `shared_machines` op hands the port; words as the backend or the gateway wrote
them at `4ff5b4a4c6`):

| code | status | answer | from |
|---|---|---|---|
| NOT_SHARED | 404 | `{ status: 404, body: { success: false, error: { code: 'NOT_SHARED', message: 'This machine is not shared with you.' } } }` | backend `routes/machineShares.ts:157` |
| NOT_FOUND | 404 | same shape, `'Machine not found.'` | `machineShares.ts:112` |
| PUBLIC_DOMAIN | 400 | same shape, `'Everyone at @gmail.com is not offered: it is a public email domain.'` | `machineShares.ts:130` |
| NOT_SIGNED_IN | 401 | same shape, `'invalid_grant: token revoked'` (the token error's own words) | gateway `accountHttp.ts:54` |
| AUTH_UNAVAILABLE | 502 | same shape, `'fetch failed'` | `accountHttp.ts:54` |
| BACKEND_UNREACHABLE | 502 | same shape, `'Could not reach the Harness backend (ECONNREFUSED). Check the connection and try again.'` | `accountHttp.ts:77` |
| BACKEND_TIMEOUT | 504 | same shape, `'The Harness backend did not answer POST /api/machine-shares/abab…ab/add within 20s. Try again in a moment.'` | `accountHttp.ts:94` |
| BACKEND_BAD_RESPONSE | 502 | same shape, `'The Harness backend answered POST /api/machine-shares/abab…ab/add with an unreadable reply. Try again in a moment.'` | `accountHttp.ts:86` |
| UNAVAILABLE | (502) | `{ error: 'UNAVAILABLE' }` (the op threw, or the service's link to the core failed) | `services/sharedMachinesProcess.ts` |
| ACCOUNT_CHANGED | 409 | same shape, `'The account changed. Refresh and try again.'` | `accountHttp.ts:59` |
| RATE_LIMITED (no line of its own) | 429 | same shape, `'Too many requests. Try again in a minute.'` | backend `middlewares/routeRateLimit.ts:82` |
| words in the code slot | 502 | `{ status: 502, body: { error: 'connect ECONNREFUSED 10.0.0.5:443' } }` | a proxy's string error |
| no code, no words | 500 | `{ status: 500, body: { success: false } }` | |

The machine id in the two paths is the script's `'ab'.repeat(16)` written out.

- [ ] **Step 3: Run it, with a throwaway home**

```bash
cd "$WT/cli" && env -i PATH="$HOME/.local/node22/bin:/usr/bin:/bin" HOME="$SCRATCH/home" \
  node_modules/.bin/tsx "$SCRATCH/portFailureSnapshot.ts" "$SCRATCH/before/cli" "$WT/cli"
```

(`env -i` and the throwaway `HOME`: the service's imports resolve the data folder from the home, and must never reach
this computer's own `~/.harness`, cli/AGENTS.md rule 6.)

Expected: 13 rows. The "after" column holds only `SHARED_MACHINE_LINES` lines: `This machine is not shared with you.`,
`Machine not found.`, `Sharing with a public email domain isn't offered.`, `The Harness backend could not be reached.
Try again in a moment.` (NOT_SIGNED_IN through UNAVAILABLE, and the words row), `Harness refused it (409). Try again
in a moment.` (ACCOUNT_CHANGED), `Harness refused it (429). …` (RATE_LIMITED). The "before" column holds the answer's
words for each row that carried a message (the PUBLIC_DOMAIN row names the domain, the timeout row the path).
Run it again on the PR's final head before writing the PR body; the after column must not change (this PR changes no line).

- [ ] **Step 4: The PR body**

The table; under it the script in a collapsed `<details>` block, with the three commands. Then, named in the PR:
- No line changes for a person (the snapshot's after column is `e2131baf46`'s).
- The one named residual, as the leader approved it: an object passed to a function's own `KnownLines` parameter
  (`dataOf(reply, someObject)`) is not traced; the walk is syntax only. `lineOf`, `new KnownLine` and a known-line
  `super` take only a table by name or the function's own `KnownLines` parameter, so nothing else is left open. Today
  every call to such a function passes a named table (`messages/sharedTabs.ts`).
- `lib/connectors/vaultOps.ts` (core-listed) answers an op's `error.message`: the core is not touched; PR 2 names it.
- The not-yet-folded counts (the table above), and that PR 2 lowers ConnectorError, GatewayError and SignInError to
  zero and moves them to `FOLDED`, then PR 3 MessageError, RefusedError and NotSentError.
- Platforms: none at run time (a spec and two exports); the spec runs in every `cli-tests` shard.
- Evidence: each task's red-then-green run, `npm run typecheck`, the vitest runs below, the real-tree walk's time, and
  the leader's `cli-core` on Node 24.

---

## Final verification (after Tasks 1–4 land)

From `cli/`, with `export PATH=$HOME/.local/node22/bin:$PATH HARNESS_TEST_WORKERS=4`:

```bash
npm run typecheck
npx vitest run src/lib/knownLine.check.spec.ts src/lib/knownLine.spec.ts src/services/sharedMachines.spec.ts \
  src/architecture.spec.ts src/testing/coreSpecs.spec.ts
```

Expected: no type errors; all pass. `coreSpecs.spec.ts` passing shows `architecture.coreSpecs.txt` is still current
(the new spec guards no core file). Record the real-tree case's duration from the vitest output in the PR. Then
`git diff --stat e2131baf46` shows exactly two files: `cli/src/lib/knownLine.check.spec.ts` (new) and
`cli/src/services/sharedMachines.ts` (2 lines). The leader runs `cli-core` on Node 24.
