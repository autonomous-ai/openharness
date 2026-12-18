# The tab's pane cap is the one count on the harnesses an agent starts (#5656)

## Why

An agent may have 8 live harnesses and a computer 40 (`SPAWN_LIMITS`, `cli/src/agentClient/commands.ts`). A person with a
full tab hears "I'm at my 8-agent cap" long before the tab is full. Ken, 2026-12-18: no count per agent and none per computer.
`harness new` is refused by count only when the tab it opens in is full, and an agent may open one in another tab of the
account.

## What changes

1. `livePerHarness` and `livePerMachine` go, with their refusals (`OPEN_LIMIT`, `MACHINE_LIMIT`). `depth` (1) and the start
   rate (20 in 10 minutes) stay.
2. A full tab refuses the start, by name, before anything is started (`SPAWN_LIMIT`, reason `TAB_FULL`):
   `"openharness-01" is full: a tab holds 128 harnesses. Nothing was started.` The next step is to close one or name another
   tab.
3. `harness new … --tab "<name>"` opens the harness in that tab. The MCP tool `harness_start` takes `tab`.
4. `whoami`, `harness close`, `harness help` and the MCP instructions stop saying "of 8". `whoami` still counts what the
   caller has open, and says when its tab is full.

No new setting.

## Which tab

- **Without `--tab`**, as today: the Desktop opens it beside the agent that started it, in the first tab that shows that
  agent and has room (`started_children.dart`). So the start is refused only when every tab showing the caller is full.
- **With `--tab`**, the tab whose name is the one given, in any letter case, as the person reads it in the app. No match:
  refused, with the tabs' names. Two tabs of that name: refused, with the start of each id, which `--tab` takes too. It makes
  no tab.
- It works with `--machine` too. A harness started on another computer opens in no tab today.

With `--tab` the CLI adds the pane itself once the harness exists: one `pane.add` through this computer's daemon
(`POST /api/desk/ops`), the same write the apps make. Every window then shows it. The start leaves out `parentAgentId`, or a
Desktop could also open it beside the caller. Cost: its pane does not say "Started by <name>". Its task still does, and the
depth limit holds, because `startedBy: 'agent'` is still sent.

If the engine is still installing, there is no harness to add yet. The tab is kept on the ledger's pending line, and the pane
is added when the caller's next command finds the harness started, where its start is recorded today.

## How the CLI knows a tab is full

It reads the desk (`GET /api/desk` through the daemon, about 200 ms on the Mac Studio, 3 s at most) and counts the tab's panes
against one constant, `DESK_MAX_PANES = 128`.

- **The constant and a test (chosen).** A CLI test reads the number from `backend/src/lib/desk.ts` and fails when the two
  differ.
- **The desk's own refusal cannot do it.** `pane.add` needs the harness's id, so it comes after the start, and a full tab
  answers 200 with nothing changed. With `--tab` the CLI still reads that answer: if the tab filled meanwhile, it says the
  harness runs and is not in the tab.

**Cost:** a pull request that changes only the backend's number must run this test, so `desk.ts` joins the CLI's inputs in
`scripts/ci-plan.py`. That needs two security reviews and a merge by hand.

**When the desk cannot be read** (signed out, backend away): without `--tab` the start goes ahead, as no tab is known to be
full. With `--tab` it is refused, as the tab cannot be found.

## Tabs shared with other accounts

In a tab this account shares, every harness of the account in it is shared with the others. With `--tab`, an agent could put
a new harness in front of other people with no one asked. The apps share one into another account's tab only when a person
puts it there.

**My pick:** `--tab` refuses a tab shared with another account, either way round, unless the caller is in it. The messages
service's `shares` answer says which those are. If it fails, `--tab` is refused; Agent Messages off means no tab is shared.

## The core's watch bounds

`cli/src/core/toolWatches.ts`: `TOOL_WATCH_MAX_AGENTS` 8 → 128, so one `harness wait` follows a full tab by push, held to
`DESK_MAX_PANES` by a test. `TOOL_WATCHES_MAX` 64 → 160, so every harness of a full tab can wait, and the total stays bounded.
The pull request gives the cost of one event at both bounds, before and after. Needs the `cli-core` receipt and Builder07's
core review.

## What this allows

- The total is bounded by the tab only where a window opens the harnesses. With no window open, signed out, or on another
  computer without `--tab`, what is left is depth and the rate: up to 120 starts an hour from one agent, with no total.
- Starts made together can pass the check before their panes are on the desk. The extra ones run, and are in ⌘O.

## Tests, failing first

1. An agent with 60 live harnesses, on a computer with 200, starts one more.
2. Its tab at 127 panes: it starts. At 128: refused by name, and no `agent_create` is sent. In two tabs, one with room: it
   starts.
3. `--tab`: found by name in any case; unknown, doubled, full and shared tabs are each refused before the start; the pane is
   added once; a tab that filled meanwhile is said; a pending start keeps its tab.
4. The desk unreadable: starts without `--tab`, refused with it.
5. `DESK_MAX_PANES` equals the backend's number, and a change to `desk.ts` alone selects the CLI's suite.
6. Depth and the rate refuse as before.

## Order and platforms

The branch is built on #5642 (`1fa9c14b19`), where the backend's number is already 128 (Ken, 2026-12-18). The pull request
stays a draft against main until #5642 merges, then rebases on main. Same on macOS, Linux and
Windows; tested on macOS here and in CI on Linux.
