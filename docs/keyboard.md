# Keyboard

Use **Tab** for a workspace group and **Harness** for a running agent session.
See [product terminology](terminology.md).

Every action has a key or a palette entry, and every key can be remapped.

The defaults, in the workspace:

| Keys | Action |
|---|---|
| ⌘T | New tab — opens the same quiet welcome page shown at startup. Use ⌘N to create a harness, ⌘P to open one, or ⌃⌘S for the Store |
| ⌘O / Ctrl+O (Linux) | Open Project — the unified picker starts in projects (`#`), with projects containing open panes first and alphabetical order within each group |
| ⌘P / Ctrl+P (Linux) | Open Harness — the unified picker for harnesses, machines (`@`), projects (`#`), agents (`&`), models (`:`), and Store (`*`). Opens in the current tab and tiles its panes, or focuses the harness if already here |
| ⇧⌘P / Ctrl+Shift+P (Linux) | Search commands; from a selected picker result, search actions for that item |
| ⌘R / ⌘D | Split right / down — open the New Pane picker with the requested direction, then choose an existing harness or create one |
| ⌘N | New Harness — choose an Agent or Harness, Project, and Options, then activate New Harness. Lists filter as you type; Return chooses and Escape returns to the form. Project accepts a folder, a new project name, or a repository. Options include model, permissions, agent profile, branch, and worktree |
| ⌘B | Boss mode: describe a task, it picks the harness |
| ⌘W · ⇧⌘R | Close tab · rename tab |
| ⇧⌘T | New terminal in the current project |
| ⇧⌘N | Clone Harness — another harness like the focused pane's (same machine, project, harness, Codex account, permission mode, named agent) with a fresh conversation. No dialog; fork minus the context |
| ⇧⌘E | Restart Harness — the focused pane's harness starts again in place, resuming its conversation where the engine can. Asks first; the pane, its folder and its settings stay. (Not ⇧⌘R: that renames the tab) |
| ⌘1 … ⌘9 | Select tab by position |
| ⇧⌘] · ⇧⌘[ · ⌃Tab · ⌃⇧Tab | Next · previous tab |
| ⌘] · ⌘[ · ⌘Y | Forward · back through visited harnesses · full history |
| ⌘H ⌘J ⌘K ⌘L · ⌘arrows | Focus the pane left · below · above · right |
| ⇧⌘arrows | Move the focused pane |
| ⌘⏎ · ⌘; · ⇧⌘W | Zoom or restore · last pane · close pane |
| ⌃⌘S | Harness Store |
| ⌘M | Machines — connect another computer |
| ⌘I | Models — subscriptions, local models, shared models, and APIs |
| ⇧⌘L / Alt+Shift+L (Linux, Windows) | Layout palette: grid shapes and List. The same key again steps it; a card's digit (1–7) applies |
| In List: ⌘↑ ⌘↓ · ⌘K ⌘J / Alt+↑ Alt+↓ · Alt+K Alt+J (Linux) / Alt+↑ Alt+↓ · Ctrl+Shift+K Ctrl+Shift+J (Windows) | Select the previous · next row, wrapping. While zoomed, the zoom follows |
| In List: ⇧⌘↑ ⇧⌘↓ / Alt+Shift+↑ Alt+Shift+↓ (Linux, Windows) | Move the selected row up · down, stopping at the ends |
| ⌘F · ⌘G · ⇧⌘G | Find in terminal · next · previous match |
| ⇧⌘F / Ctrl+Alt+F (Linux) / Alt+Shift+F (browser) | Toggle inactive pane shading. Off by default; also available in Appearance → Workspace |
| ⇧⌘I | Harnesses needing input |
| ⌘, · ⌘/ | Settings · keyboard shortcuts |

First launch and every new regular tab show the same “Follow your curiosity.” page with
three clickable shortcuts: ⌘N to start a new harness, ⌘P to open a harness, and
⌃⌘S to browse the Harness Store. The hints follow the current keyboard bindings.

A harness can have views in several regular tabs, with one view per tab; closing a pane only removes that view.
The view closes immediately, without a minimize animation.

Cmd-P opens an empty search field. Cmd-O inserts an editable `#` for projects.
Type `&` to choose a different agent for the focused harness. The pane header's agent name opens the same picker. Switching saves the old session, keeps the project and pane in place, and hands off to agents that accept an initial message (OpenCode, Codex, Claude Code and Hermes). Harness writes a handoff record to `.harness/handoff/` in the project, kept out of git: your requests, the last answer, git state, the commands already run, and a readable transcript, with secrets redacted. The new agent is asked to read it and wait for you. A fork that has not answered yet hands off the conversation it was forked from, up to the fork. If the record cannot be written, it gets your recent requests and saved answers instead. When there is nothing to hand off, a notice says the new agent started without history. The original session remains saved.
Delete the prefix to return to harness search. These fields use a thin caret and
no separate prompt character.

In List, ⌘← and ⌘→ (Alt+← and Alt+→ on Linux and Windows) walk the shown pane, its viewers, then the rail;
they never switch rows. On a Mac, a focused text field (a composer, Find) that holds text keeps its own ⌘arrows; on Linux
and Windows, Alt+arrows from a composer switch rows as anywhere else. Split and the resize command are
off in List, and zoom hides the column. The divider beside the pane's viewers is dragged with the pointer; Tab does not
reach it, and a screen reader's increase and decrease step it.

Use **⌘R / ⌘D** or **File → Split Right / Split Down** to open the pane picker. The split is applied after choosing or creating a harness; Escape leaves the layout unchanged. A pane header reveals its `x` close action on hover; **⇧⌘W** closes the focused pane and **⌘W** closes the tab.

When a split needs more room, the workspace expands and scrolls to keep both panes readable. Keyboard focus brings the selected pane into view. Splitting remains available up to the tab’s 64-pane limit.

In a picker: ↓ ⌃N ⌃J and ↑ ⌃P ⌃K move, and ⏎ opens. In the unified picker, Return opens the highlighted harness; a paused harness resumes and opens. Machines and projects open their harness lists inside the picker. Model management opens the existing Model Manager terminal; API connections open the existing edit dialog. Cmd-Shift-P (Ctrl-Shift-P on Linux) searches named actions for the selected item. Commands name their target, and cancelling or completing an action returns to the same search. Filters and sorting are explicit commands. The preview has no action strip or keyboard footer. Existing remappable Ctrl-S lifecycle shortcuts remain available. Escape returns from a scoped list or closes the picker. ⌘⏎ accepts into the same requested destination. ⌃/ toggles the preview. Page Up/Down pages the result list; Shift-↑/↓ scrolls the preview by one line without leaving the search input. Cmd-P starts without a selected row and shows the resource type hints in the preview area. Typing selects the first match; arrows or Tab can select a row without typing. Enter does nothing until a row is selected.
Cmd-P has no New Harness row; use Cmd-N to create a harness, including when no harnesses match.
All Cmd-P results use one line each, with the name and activity age when available. Machine, project, model, API connection, and Store details appear in the preview. For harnesses, the preview shows the machine, project, and branch directly beneath the name; these fields remain searchable.
Unavailable harnesses are dimmed, with a short reason replacing the age. You can select them to read the saved preview, but Enter and click do not open them. Reconnecting the machine makes its harnesses available in the same picker.
The terminal keeps ⌘C, ⌘V, ⌘A, Esc, ⌥⏎ and ⌃C for itself. `pane.pin`, `pane.focus_1…9`,
`pane.resize`, `pane.reset_sizes`, `machine.link` and a few others ship unbound and are in the palette.

### In a web page

A web page in a pane (a viewer, the Browser, a web pane) gets the keyboard when you click it, and its pane's frame
moves there. Moving to its pane with a Harness key (⌘H ⌘J ⌘K ⌘L, a pane number) or a click on its frame does the same.
The page's own script cannot take the keyboard or move the frame. Closing a menu or a dialog over the page gives it the
keys back. On a Mac, Linux and Windows.

| Keys, typed in a page | 1.5.2 | Now |
|---|---|---|
| Letters, Return, Esc | Went to the terminal of the pane focused before | The page |
| ⌘C ⌘X ⌘V ⌘A | The terminal's copy, cut, paste, select all | The page's, on any keyboard layout |
| A bound ⌘ key (⌘T ⌘P ⌘W ⌘1…9 ⌘N ⌘B and the rest) | Harness's | Harness's, before the page |
| ⌘H · ⌘M | Focus left · Machines | Focus left · Machines, before the menu's Hide and Minimize |
| ⌘F · ⌘G · ⇧⌘G | Nothing: the page's pane has no terminal | The page's |
| A sequence (`cmd+k cmd+l`) | Harness's | Harness's: after its first stroke the next ones are the keymap's, plain letters too, until it ends |
| ⌃Tab · ⌃⇧Tab | Next · previous tab | Next · previous tab, before the page |
| Another bound ⌃ key | Harness's | The page first; Harness's when the page leaves it |
| ⌘arrows · ⇧⌘arrows | Focus · move the pane | The page first (a line's start and end in a field); Harness's when the page leaves them. ⌘H ⌘J ⌘K ⌘L, ⌥⌘← ⌥⌘→ and ⌘1…9 still move, before the page |
| An unbound ⌘ key | The menu bar | The page, then the menu bar; Quit and Hide Others first |

In the Browser the page keeps ⌘← ⌘→ as Home and End and ⌘↑ ⌘↓ as its top and bottom, with ⇧ to select, as every Mac
browser does; ⌘H ⌘J ⌘K ⌘L move the pane from it.

On Linux and Windows, Ctrl and Alt stand for ⌘, and Harness's keys come first:

- **Harness's, before the page:** every bound Ctrl or Alt key (Super too on Linux), and a sequence's first stroke with
  them. By default on Linux Alt+arrows, Alt+H J K L, Alt+1…9, Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+Shift+P and the other Alt
  keys; on Windows Alt+arrows, Ctrl+1…9, Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+Page Up and Down, Ctrl+Shift+P and the other
  Ctrl+Shift and Alt+Shift keys.
- **The page's:** Ctrl+C X V A Z Y, Ctrl+Shift+Z (so on Windows it redoes in the page rather than zooms), Ctrl with
  arrows, Home, End, Backspace or Delete (unless bound to move to another pane or tab), find (Alt+G, Alt+Shift+F,
  Alt+Shift+G on Linux; Ctrl+F, Ctrl+G, Ctrl+Shift+F, Ctrl+Shift+G, Alt+Shift+G on Windows), AltGr's characters, and
  every other key.

Remap anything in `~/.config/harness/keybindings.jsonc` (`$XDG_CONFIG_HOME` respected). The file is
JSONC: `{ "version": 1, "bindings": [{ "keys": "cmd+k cmd+l", "command": "pane.focus_right",
"when": "workspace" }] }`. Sequences are one to four strokes; `"command": null` unbinds a key or a
whole prefix; `when` is `workspace`, `terminal` or `picker`. The file is watched and reloaded on save;
a bad edit keeps the last good keymap and says what was wrong. **Keyboard shortcuts (⌘/)** lists the
effective bindings in searchable groups. Select a row and press Return to practice it without
executing the action. The popup follows Appearance ▸ Terminal for its font and size.
**Edit keyboard shortcuts** opens a commented config template with every command id.

In both modes of the box the line is a readline: ⌃A ⌃E ⌃F ⌃B and ⌥←/→ move, ⌃W kills a word (stopping at `/`), ⌃U kills to the start, ⌃H and ⌃D delete a character each way, ⌃Y puts the last kill back. ⌃N/⌃J and ⌃P/⌃K move the highlight — ⌃K is "previous", as in fzf, not kill-line — ⌃M is Return and ⌃[ or ⌃G is Escape. Every entry of the box's bottom line is also a button.
