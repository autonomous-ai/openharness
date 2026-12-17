# Five more Claude Code 2.1.351 waits from the binary's wait lines ring Needs you (#5648)

## Intent

#5640 (PR #5647) added a second lister source: the Claude Code binary's own wait lines. At 2.1.351 that source shows
five waits #5647 does not read. Its ledger holds them as `open: '#5648'`, and the version gate holds them until each
has an outcome. While one is unread, a person away from the terminal is never told the agent waits on them. This is
part of Ken's "the dial rings when an agent waits".

## Goals

- **Every `open: '#5648'` entry closes**, each with one outcome. #5647 adds these five ledger screens as
  `open: '#5648'` (Builder13 on #5640, 15:59), so its "no screen open" test is held for them until this item:
  - a reader with a capture;
  - a reader with a from-source fixture;
  - a mapping to a screen already read;
  - "not a wait", with a reason.
- **The dial answers only a decline or a one-session allow.** It never offers a row that installs something, writes a
  lasting setting, or acts on the person's account or another machine. The person answers those on the computer.
- **Evidence.** Each reader gets a red-then-green test on its fixture. The ledger check passes at 2.1.351. The PR
  carries the `cli-core` receipt.

## Non-goals

- Codex, and any screen #5647 already reads.
- #5647's other Found items: the default-offer stuck chat, more `BEFORE_CONVERSATION` kinds, and the older readers'
  misreads.
- A new dialog kind. A kind costs three components (CLI, backend, Desktop), and every screen here reads as a question.

## Anti-goals

- **A capture against a real account, machine, network or cloud.** Computer use, ultraplan, Remote Control and remote
  sessions never run for real (the PM). A screen fakes cannot reach is read from source, with its binary offsets.
- **Any message text in logs, rows or counts.** That covers the other session's message (the PM), the plan prompt, and
  the screen bodies.

## Decisions

- **Leader01 and the PM, 2026-12-17 (item and comments):**
  - Follow #5640's shape.
  - The dial answers only a one-session allow or a decline; installs and lasting settings are answered on the computer
    (the PO's line on #5647).
  - Throwaway home and fakes only.
  - No message text in logs: "A message from another session" rings with its kind, never its text.
  - Close each `open: '#5648'` ledger entry.
  - Code starts after #5647 merges.
- **Leader01, 2026-12-17, on the spec:** go, Approach 1, and all three picks stand:
  - ultraplan: the dial offers the local row and the decline only;
  - Remote Control's send: the dial offers only Not now;
  - the held message rings with its fixed line and no sender name (a self-chosen name could pass for the person's own
    session).
- **Leader01, 2026-12-17, on the plan:** go. At a short pane, computer use's "This terminal is too small…" notice rings
  with its title and every row "answer on the computer"; if #5647's mark can't express that, it reads nothing there and
  goes under Found. Ultraplan's capture: a fake origin, every proxy refused, Esc only, never Run.
- **Leader01, 2026-12-18, on T4:** ultraplan cannot be reached with fakes (`/ultraplan` is held back by a server-side
  gate) and its rows are not in the strings. It is read by its title alone, with every row "answer on the computer",
  so it rings and the dial sends nothing. Its fixture is from source with the rows written `<row>`, and the README says
  the rows are unknown. If #5647's mark can't carry it, it is recorded as reported, not read, under Found. No new item.

## Design

### The five, from the 2.1.351 binary

Read from the linux-x64 package's string pool. Offsets are given there; a from-source fixture cites one platform's
offsets.

| Ledger line | What the pane shows | Rows, in order | Outcome |
|---|---|---|---|
| "choose: turn computer use on, turn it off, or not now" | `Turn on computer use?`, drawn in this session's pane when computer use is enabled from `/mcp` or a mod asks for it | Turn on (lasting: written to settings), `Turn off computer use in all projects` (lasting, machine-wide), Not now | Walked question. **Dial offers Not now only.** Capture tried on the Mac rig (`/mcp` → computer-use → Enable, fake key); from source if the entry needs a real account. |
| "choose: run ultraplan in the cloud" | `Run ultraplan in the cloud?`, drawn locally before any cloud session starts, when a prompt runs `/ultraplan` or contains "ultraplan" (so a message sent from the dial can stop here) | Run in the cloud (clones or uploads the repository to a cloud session, and turns Remote Control off for this session); a row that keeps the plan local (`Refine local plan` sits near), and a decline; the labels are fixed by the capture | Walked question. **The dial offers the local row and the decline, not Run** (below). Capture with a fake OAuth token, a git repository with a fake origin, and every proxy at a refusing local port, then Esc; never answered. |
| "choose: turn on Remote Control and send, or not now" | `Remote Control is off, so this session can't be sent`, `/send-to-project`'s step, mid-turn in this session's pane | `Turn on Remote Control and send`, Not now | Walked question, from source (it needs a claude.ai account and its Projects). **Dial offers Not now only** (below). The flow's sibling lines (`confirm: turning Remote Control on to send`, `choose: the project this session is sent to`, `confirm: the message sent to the project`) stay grandfathered and reported, unless the source shows the mapped line is one of their screens. |
| "A message from another session needs your approval" | The held-message screen (`Held message from another session`), already read as the `held_message` dialog with captures | (answered in the terminal, as every dialog kind is) | **Mapped** to the existing `cross-session-message-held` ledger screen. It rings with its kind's fixed line, and no sender name or text travels. |
| "A hook run for this remote session requires confirmation" | No screen of its own found in the strings. It reads as the notice line for a permission ask in a session that runs elsewhere, seen through `claude --cloud`, whose pane shows the ordinary permission prompt | (the permission prompt's rows) | **Mapped** to the existing `tool-permission` screen, with the reason in the ledger. Its first task checks the source for a screen of its own; one with its own rows or footer gets a fourth reader, from source. |

### Rows the dial does not offer

#5647 brings the rule (the PO's ask, in progress at its head `097f3f37bf`): a row that installs or writes a lasting
setting shows "answer on the computer" in place of an answer. This item builds no second way. It marks the three new
screens' rows with #5647's mark, in whatever form #5647 merges it. A row number is its count of Down presses from the
first row, so the rows the dial may send keep their numbers. Each screen keeps at least one row the dial may send (its
decline); a test guards it. The exceptions are those the leader ruled to ring with every row on the computer:
ultraplan, read by its title alone, and computer use's short-pane notice.

### The ledger

In `cli/src/engines/waitingScreens/claude.ts`:
- the three new screens map their `need:` sources;
- `cross-session-message-held` and `tool-permission` gain the two `need:` ids;
- no `open: '#5648'` entry is left, and the ledger spec passes at 2.1.351.

### Fixtures

Captures and from-source fixtures follow #5647's README (`cli/src/engines/claude/__fixtures__/README.md`): 100×30,
80×24 and 60×20 where captured. Each from-source fixture names its offsets and what it assumes. Every fixture passes
`fixtureRedaction.spec.ts`. Each reader gets #5647's guards: its words in a draft, the scrollback, a moved cursor,
and a pane shorter than the screen.

## Constraints

- **CLI only**: `engines/claude/screen.ts`, the ledger, fixtures, specs and the README. No core-listed file, no new
  dialog kind, and nothing stored, synced or exposed beyond a question's fixed title and its offered row labels, as
  today.
- **Order**: code starts after #5647 merges; its readers, ledger and wait-line source are this item's base.
- **Platforms**: the readers parse pane text, the same on macOS, Linux and Windows. Computer use is macOS-only. Its
  capture is tried in a private tmux on the Mac Studio, which has no window server for builders; a screen that needs
  one (or a macOS permission) is read from source, and no MacbookPro time is asked.

## Approaches

1. **(Picked) Walked questions with rows the dial does not offer, plus two mappings.** It is the smallest change that
   rings each wait and keeps every lasting row off the dial. It costs one row flag.
2. **New dialog kinds** (answered only in the terminal). This keeps every row off the dial, but costs three components
   per kind, and the person can't even decline from the dial.
3. **All rows offered, as #5647 does.** That breaks the PO's line: Turn on computer use and Remote Control's send are
   lasting or reach the account.

## Left to the builder

- Each screen's exact rows, footer and order: fixed by its capture, or by its source.
- Whether computer use's entry is reachable with fakes; if not, it is read from source.
