# The leader sends keys to a teammate's pane

Status: approach A chosen by the PM (2026-12-08); Ken decided the dialogs (2026-12-08). GitHub issue #4886.

## Intent

Ken (2026-12-08): the tab's leader helps the person unstick its builders. Today the leader can read a teammate
(`harness show`) and message it (`harness send`, which pastes text and presses Enter), but it cannot press a single key,
so a stuck message or a builder's dialog waits for the person. With this change the leader presses the keys the person
would press: Enter, Esc, arrows, a digit to pick an option, Ctrl-C. On this computer and on the person's other
computers in the tab.

## Goals, non-goals, anti-goals

- **Goal.** The leader of a team tab unsticks a teammate's pane with keys: sends a held message's Enter, closes a
  popup, picks an option of a dialog, interrupts a turn.
- **Goal.** It works for a teammate on another of the person's own computers in the tab, by the path `harness send`
  takes today.
- **Non-goal.** Typing text into a pane. `harness send` stays the way to give a teammate words.
- **Non-goal.** Another account's computer (a tab another account shares): refused.
- **Anti-goal.** The leader typing a password, a code or a secret: no key that types a letter, word or paste exists in
  this command.
- **Anti-goal.** Any teammate, or any agent outside the tab, pressing keys in someone's pane.
- **Anti-goal.** Content in logs or measures.

## Approaches considered

- **A. A key command in Agent Messages (chosen).** `harness keys <teammate> <key>...`. The Agent Messages service (an
  edge service, not the core) carries it as it carries a message, and the teammate's computer presses the keys through
  a key door the core offers every client (section 4).
- **B. Answers through the questions API.** Pick option N of the dialog the teammate's screen shows. Safer, since it
  answers only a dialog Harness reads, but it cannot send a held message's Enter, Esc or Ctrl-C, and trust or sign-in
  screens may not read as questions. Not chosen.
- **C. Keys inside `harness send`.** Mixes words and keys in one command and makes "no text" hard to hold. Rejected.

## Prior art: the Swarm Lead's keys (2026-10-23 to 2026-11-14)

- **What it did.** `harness super-tab type AGENT [TEXT] --key K…` (CLI #1646 `218f482b44`, backend #1643 `ad6c2ffbf3`):
  the Lead typed text and keys (`enter`, `esc`, `tab`, arrows, `ctrl-c`, `0`-`9`; Ctrl-D left out because it closes an
  engine) into an agent's pane. No dialog rule, no digit or rate cap. The Super Tab service pressed them through
  `core.panes.input`.
- **How it crossed computers.** Through the backend, not the E2EE relay: a Mongo `SuperTabTerminalRequest` picked up by
  the worker's host (`POST /api/super-tabs/hosts/:machineId/terminal`), checked by `mayDrive()`; the host also checked
  the agent was this machine's and still the same harness ("changed, ask again").
- **The core door, and why it went.** #4276 `4a9f32e1f2` (2026-11-13) made a generic door: `core/terminals/panes.ts`
  (`createPanes`: `screen`, `input`, `inputIfScreen`, a per-pane queue under `deviceInput.legacyWrite`), local-API
  queries `pane_screen`/`pane_input`/`pane_input_if_screen` answered only for services in `PANE_TYPERS =
  ['superTabs']`. It was removed the next day with the Swarm (#4303 `00a2f66fbd`); `docs/design/2026-11-12-core-audit.md`
  section 5 (order 11) gives the reason: rule 5, the core grows no mechanism for a component, "not even a generic one
  only it would use".
- **What the person saw.** Until v4, a note "<who> typed <text> + Enter in <agent>'s terminal" in the agent's group
  (text redacted, 200 characters); v4 dropped it. No measures.
- **What this design takes from it.** The key list (the same one), one key at a time under the write lock with a
  per-pane queue, the "same harness, else ask again" check, Ctrl-D left out. **What it does not take:** free text, the
  cloud-stored request (this design uses `harness send`'s E2EE path), and a door only one component uses (see section 4
  and Open).

## The change

### 1. The command

`harness keys <teammate> <key> [<key>...]`, run by an agent in a pane, as `harness send` is. Each key is one of:
`Enter`, `Esc`, `Up`, `Down`, `Left`, `Right`, `Tab`, `0`-`9`, `C-c`. Anything else is refused before anything is sent,
with the list in the error. At most 16 keys in one command, and at most one digit (a digit picks an option; two would
type a code). The keys are pressed in order. The command prints `sent` or the refusal, as `harness send` does.
Any dialog may be answered this way, a permission dialog included (Ken, 2026-12-08): the code limits the keys, never
the dialog. When the leader should answer one is guidance, in docs/joining.md (section 8).

### 2. Who may send

Only the tab's leader, to a member of the same tab. The computer that holds the teammate's pane checks it: the sender
is the leader of a tab the teammate is in, by the same tab directory Agent Messages already reads. A teammate that is
not the leader, a pane outside the tab, and an agent with Agent Messages off are refused. A harness the sender started
itself (`harness tell`'s case) gets nothing new: this is the tab's leader only.

### 3. Which computers

This computer and the person's own other computers paired to it, by the path `harness send` takes (the E2EE relay to
an owner's machine). A tab another account shares, and a computer shared with this one (a guest), are refused: keys
reach only the person's own computers.

### 4. How the keys are pressed (touches the core)

Agent Messages runs outside the core, and today only the core itself can press a logical key with its guards (the
control lease, the device's write lock, `LEGACY_KEYS` in `lib/terminalBackendCoordinator.ts`; `core/input.ts`,
`core/terminals/control.ts`). Desktop's own path, raw bytes over a terminal stream, takes the pane away from the
person's view or opens read-only while Desktop shows it, which is nearly always in a team tab. So the core offers one
door: **press one logical key from `LEGACY_KEYS` in a pane, under the control lease**, to any client of the local API
(Desktop, the TUI, a phone, a service opening it as the computer's owner's tool), not a door for Agent Messages alone.
Why the core (PM, 2026-12-08): input is the core's work, and the door is one for every client, not for a component. Agent Messages is its first user. Who may press keys in a team tab (the
leader, the key list, the limits) stays in Agent Messages. The pull request says why every session needs the door, and
adds a line to `cli/src/architecture.coreFiles.txt` only if a new file joins the core's process.

### 5. What the person sees

- The teammate's pane shows `⌨ <leader>` in its header for about 5 seconds, as a message shows `← <sender>` today.
- Show Agent Messages lists the keys: time, from → to, `keys: Enter` (key names are not content), and the result.

### 6. What is logged and measured

A log line per command with the tab, the count of keys and their kinds (letters of the allowed list only), and the
result; no content, no ids of people. Measures: counts of commands sent and refused, by reason.

### 7. Limits

At most 60 keys a minute per sender, refused past it with a reason the sender can act on. At most 16 keys per command.

### 8. docs/joining.md

The PM unsticks a builder with keys, by this command: a held message's Enter, a popup's Esc, a dialog's option, a
turn's Ctrl-C. It answers a builder's dialog when the action stays inside the item, and refuses (then tells the
person) for production, secrets, real accounts, the person's own apps or services, deleting outside the worktree,
pushing to the base, a release or deploy: the watcher section's existing list, unchanged. It never types text into a
builder's pane; `harness send` carries words. "Only the person answers a dialog" and "never types into a teammate's
pane" change to match; every other PM rule stays. Docs that say only the person answers
a dialog (`docs/design/2026-10-11-agent-client.md:280` and the CLI's refusal texts) change with it where the leader's
keys now reach.

### 9. The parts that do not wait on the key door (detail)

- **The command's copy.** `harness keys <teammate> <key>...` prints `sent` once every key is pressed. Refusals, each
  one line the sender can act on: `not the tab's leader`, `<teammate> is not in this tab`, `<teammate> is on a
  computer shared with you, not yours` (or another account's tab), `<key> is not a key harness keys sends: Enter, Esc,
  Up, Down, Left, Right, Tab, 0-9, C-c`, `one digit per command`, `at most 16 keys`, `60 keys a minute: try again in
  <n> s`, `<teammate>'s Harness is too old for keys`, `<teammate> changed, ask again` (the pane now holds another
  harness than the one the sender named), `<teammate>'s computer is offline`.
- **The leader check, on the receiving computer.** It reads the tab from its own Agent Messages directory (the tab
  setting, or the roster of a tab another account shares, which is refused anyway), and takes the sender's pane as
  the leader only when that pane's harness is the tab's leader. It checks again that the named teammate is the harness
  in that pane now ("changed, ask again", as the Swarm host did).
- **Show Agent Messages.** A key command is an entry of its own kind in the tab's history: time, from → to,
  `keys: Enter` or `keys: 2 Enter`, and its result (`sent` or the refusal's word). The pane header shows `⌨ <leader>`
  for about 5 seconds on the teammate's pane, beside today's `← <sender>` mark, from the same `messages_changed` frame.
- **docs/joining.md.** Line 19 "Only the person answers a dialog on Harness." becomes "The person answers a dialog, or
  the PM by `harness keys` within its rules below." Line 343 "never opens, closes, resumes or types into a harness"
  keeps "types into" for text and adds "it may press keys in a builder's pane with `harness keys`". The watcher's
  "Needs the person or held" (lines 428-433) becomes: the PM answers a builder's dialog with `harness keys` when the
  action stays inside the item; for production, secrets, real accounts, the user's own apps or services, deleting
  outside the worktree, pushing to the base, a release or deploy it does not, and tells the user in one line as today.
  A sign-in that needs a password or code stays with the person. A held message gets its Enter with `harness keys`.
  "Never answer a dialog or type into the builder" goes.

## Design (docs/feature-design-rules.md)

1. **Growth.** A key command leaves an entry in the tab's Agent Messages history, which already keeps at most 2,000
   per tab and drops the oldest. Nothing else is stored.
2. **Concurrency.** Keys to one pane are pressed in order, one command at a time per pane, under the lock the local API
   already takes for a key (the control lease and the device's write lock). A command that meets a pane held by the
   person's own typing waits as a person's second key would, never interleaves.
3. **Read cost.** No new reader; the history entry rides the `messages_changed` frame Show Agent Messages already reads.
4. **Scale.** 10x: ten builders on three computers, a leader pressing up to 60 keys a minute: bounded by the per-sender
   limit. The refused-for-rate count warns first.
5. **Compatibility.** An older teammate computer has no key command: the sender gets "the teammate's Harness is too
   old for keys" and nothing is pressed. An older Desktop shows the history entry as an unknown kind, or not at all.
6. **Migration and rollback.** No migration. Rolled back, the command and its entries go; old history entries of an
   unknown kind are skipped by readers.
7. **Audience.** The keys reach only a pane of the person's own computers in a tab whose leader sent them; the
   receiving computer checks it, never the sender. Logs and measures carry key kinds and counts, never content.
8. **Identity.** The keys run as the person who owns both panes, on their own computers; a guest or another account's
   computer is refused, never routed through the owner.
9. **Failure.** Offline teammate computer, closed pane, not the leader, a refused key, the rate limit, a too-old
   computer: each refuses with a reason the sender prints, and nothing is pressed in part (a command is checked whole
   before its first key).

## Decided (Ken, 2026-12-08)

- The code opens the path for the leader to send keys and limits no kind of dialog, a permission dialog included. It
  keeps: the key list (no text), the leader only, the person's own computers only, the `⌨` mark, no content in logs,
  60 keys a minute.
- When the leader should answer a dialog is guidance, not code: docs/joining.md says it, with the watcher's existing
  list of recommendations kept as it is: answer what stays inside the item; refuse production, secrets, real accounts,
  the person's own apps or services, a push to the base, a release or deploy, deleting outside the worktree, and tell
  the person.
- No screen is read before a key is pressed: the code limits keys, not dialogs (PM, 2026-12-08). One digit per command
  and "only the leader" as a guard against mistakes are approved (PM, 2026-12-08).
- The key door is in the core, one for every client (approach (a), PM, 2026-12-08); `npm run test:core` runs on it.
- **An exception to the core audit's rule 5, for input** (the repo owner, 2026-12-08, option (a2)): a key is input, the
  core's own work, so the core offers the door even though Agent Messages is its first and only client today. The same
  pull request records the exception in `docs/design/2026-11-12-core-audit.md` section 5, with this reason and date.
- "Only the leader" guards against mistakes, not a hostile agent: every agent on the computer runs as the person and
  can already drive tmux. The receiving computer checks it all the same.

## Left to the builder

- The exact local-API call that presses a key, and how a remote computer's Agent Messages reaches it.
- The `⌨` mark's place in Desktop's pane header, following the design doc and its gallery (same PR), with a Flutter
  test that clicks through it.
- Windows: the same keys through ConPTY, tested on Windows.

## Decided (PM, 2026-12-08, the plan's questions)

1. `harness keys` runs without a permission question, as `harness send` does.
2. "The same harness" means the same agent id running the same engine.
3. The refusal texts and the rewrites of "only the person answers" are the plan's drafts; the final review checks them.
4. In the person's own tab shared with another account, the leader may press keys only when the leader and the
   teammate are both the person's own harnesses; a leader of another account is refused.
5. Key commands are counted: the small change to `core/messagesLink.ts` that lets Agent Messages count is part of the
   input exception (AGENTS.md: a new path emits its measures). The backend's measure names deploy before the CLI.
6. The two-computer run uses the fake engines, which draw the same prompts; real engines later.
7. Key names are read in any case (`enter`, `ESC`).
