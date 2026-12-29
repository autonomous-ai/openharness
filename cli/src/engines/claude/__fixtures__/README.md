# Claude Code screen captures

Real Claude Code screens, each as the daemon reads a pane: `tmux capture-pane -p -e -J -S -100`, SGR kept. The
`*-from-source.txt` files are the exception: built from the binary's strings, as [From source](#from-source-5622) says.

## Screens that wait

The one list of Claude Code's screens that wait on the person, and how the reader (`../screen.ts`) reads each: a
screen is added here with its reader in the same change. A **dialog** rings as a fixed line, its kind's, and is
answered in the terminal; it is never offered as a question. A **question** or **permission** rings with its rows.

| Screen | Read as | Line | Fixtures |
|---|---|---|---|
| Tool permission, edit approval, plan approval | permission | — | inline in the reader's specs |
| Remote hook confirmation (`A hook run for this remote session requires confirmation`) | permission: the notice of a permission ask in a session that runs elsewhere, whose pane draws the ordinary permission prompt | — | none (linux-x64 103550211, 103550270, 109221281) |
| AskUserQuestion | question | — | `question-*` |
| Folder trust, also of a repository, a worktree, the home folder and changed settings | `trust` | `Trust this folder?` | `trust-2.1.347-*`, `trust-2.1.351-100x30.txt`, `trust-*2.1.358-*` |
| A folder added to the session | `trust` | `Trust this folder?` | `add-dir-*2.1.358-*` |
| `.mcp.json` servers, one and several | `trust` | `Trust this folder?` | `mcp-approve-one-2.1.351-*`, `mcp-approve-several-2.1.351-*` |
| External CLAUDE.md imports | `trust` | `Trust this folder?` | `claudemd-external-imports-2.1.351-*` |
| Sign-in | `sign_in` | `Sign in` | `sign-in-2.1.347-*` |
| Usage-limit menu | question | — | `usage-limit-menu-2.1.346-*`, `usage-limit-menu-2.1.351-*`; at 60 × 20 row 2 loses its time to an OSC 8 link (Found, not done). `usage-limit-menu-funds-2.1.357-*`: its third row `Add funds to continue with usage credits` (#6018) |
| Account | `account` | `Choose a Claude account` | `account-2.1.351-from-source.txt`, beside the transcribed 2.1.347 one (`cli/src/lib/__fixtures__/takeoverScreens.ts`) |
| Bypass-permissions warning | `bypass` | `Allow bypass mode?` | `bypass-warning-2.1.351-*` |
| API key | `api_key` | `Use this API key?` | `apikey-approve-2.1.351-*`, the key written as `x`s |
| Managed settings | `org_settings` | `Approve org settings?` | `org-settings-2.1.351-from-source.txt` |
| Held message from another session, also its wait line `A message from another session needs your approval` | `held_message` | `Deliver a held message?` | `cross-session-held-2.1.351-*` |
| MCP elicitation, form and URL | `mcp_input` | `Answer an MCP server` | `mcp-elicitation-form-2.1.351-*`, `mcp-elicitation-url-2.1.351-*` |
| Costly resume (`Continue this conversation?`) | `resume` | `Resume this conversation?` | `resume-2.1.351-from-source.txt` |
| Usage credits (`<model> now runs on usage credits. Switch models?`) | `credits` | `Use usage credits?` | `credits-2.1.351-from-source.txt` |
| Trial ended (`Add funds to continue with usage credits`) | question, its text the line `Your Claude Code trial has ended.` | — | `trial-ended-2.1.351-from-source.txt` |
| Stale reset (`Your usage limit has reset`) | not read in a pane: one line of its own, a status line answered by sending a prompt; outside a pane the hook rings it (`quota_auto_resume_stale`) | — | none |
| Auto mode can't check | `auto_mode` | `Stay in auto mode?` | `auto-mode-cant-check-2.1.351-100x30.txt` |
| Fullscreen renderer offer | `renderer` | `Try fullscreen?` | `fullscreen-offer-2.1.351-*` |
| Its view scrolled up over its permission or question, the dialog below the edge (`Waiting for your answer` over the last row) | `scrolled` | `Scroll down to answer` | `scrolled-{permission,question}-{up,pageup,pageup-first}-2.1.358-*` |
| Its permission or question over a draft in its box (`Send or clear your message to answer` over the box) | `draft` | `Clear your message to answer` | `draft-{permission,question}-2.1.358-*` |
| Dangerous `rm` prompt, blocked by itself after 2:00 (#5599) | permission | — | `autoblock-2.1.347-*`, `autoblock-2.1.351-*`, `autoblock-ticked-*` |
| Teammate prompt in the lead's pane | permission | — | `teammate-permission-2.1.351-*` |
| MCP sign-in mid-call | question | — | `mcp-signin-midcall-2.1.351-*`; at 60 × 20 the question reads only its last line, and still rings (Found, not done) |
| Sandbox network host | **not a wait** | — | `sandbox-network-blocked-notice-2.1.351-100x30.txt` |
| Auto-mode blocked action | **not a wait** | — | none |
| Teammate setup (`Set up iTerm2 split panes`) | question, its unnumbered rows walked to with Down from the first, answered only with the cursor there | — | `teammate-setup-2.1.351-*` |
| A teammate's network host (`Waiting for team lead approval`) | **not a wait**: answered in the lead's pane, a permission | — | `teammate-network-host-2.1.351-100x30.txt`, `teammate-network-host-lead-2.1.351-100x30.txt` |
| Session goal proposal (`Claude proposes a goal`, `Claude proposes replacing the goal`) | question, its text the screen's title as its row names it, also with the title out of the pane, never a line of its body | — | `session-goal-proposal-2.1.351-from-source.txt`; the replace form has none |
| Auto mode setup review (`Review proposed auto-mode setup`, then `Review rules that skip checks`) | question, its unnumbered rows walked to with Down from the first, answered only with the cursor there; its text the step's own title, also with the title out of the pane, never a line of its body | — | `auto-mode-setup-review-2.1.351-*`, `auto-mode-setup-review-flagged-2.1.351-*` |
| Auto mode default offer (`Make auto mode your default permission mode?`) | question, walked to as the setup review is; its No row offered as `No, keep current mode` | — | `auto-mode-default-offer-2.1.351-*`, `auto-mode-default-offer-paste-2.1.351-100x30.txt`, at a phone's width `auto-mode-default-offer-2.1.358-*`, `auto-mode-default-offer-paste-2.1.358-42x20.txt` |
| Auto mode billing notice (`Auto mode switched to its built-in safety check for this session`) | `credits` | `Use usage credits?` | `auto-mode-billing-notice-2.1.351-from-source.txt` |
| Computer use approval (`Claude wants these permissions`) | question, walked to as the setup review is; its text the dialog's own title, never its apps | — | `computer-use-approval-2.1.351-from-source.txt` |
| Cloud launch question (`Run this machine's hooks for cloud sessions?`) | question, walked to as the setup review is; its text the question's own title, never the person's hooks | — | `cloud-launch-question-2.1.351-from-source.txt`; the other launch questions have none |
| Computer use on/off choice (`Turn on computer use?`) | question, walked to as the setup review is; `Turn on` and `Turn off computer use in all projects` answered on the computer; at a short pane its notice, read whole: every row answered on the computer | — | `computer-use-toggle-2.1.351-from-source.txt`, `computer-use-toggle-too-small-2.1.351-from-source.txt` |
| Ultraplan cloud choice (`Run ultraplan in the cloud?`) | question, read by its title alone: its rows are unknown and never read, offered as one row `Choose`, answered on the computer; with its title out of the pane, nothing | — | `ultraplan-cloud-choice-2.1.351-from-source.txt` |
| Remote Control send choice (`Remote Control is off, so this session can’t be sent`) | question, walked to as the setup review is; `Turn on Remote Control and send` answered on the computer; read the same without its body line | — | `remote-control-send-choice-2.1.351-from-source.txt`; its next steps have none |

**Not a wait.** The sandbox network host: on 2.1.351 the host is refused. A notice is left
(`Blocked <host> · … ctrl+x y to always allow · ctrl+x o to allow for this session`) and the turn goes on, so the pane
reads as a ready prompt and nothing rings. Outside a pane the hook's `permission_prompt` with the message
`A sandboxed command needs network access` rings nothing either.

**Not a wait.** The auto-mode blocked action (2.1.347's CHANGELOG: a prompt to allow an action that auto mode blocked,
shown when Claude stops without it, `ctrl+x y` to always allow or `ctrl+x o` to allow once). It is drawn after the turn
has stopped, over a ready prompt, the same notice as the sandbox host's; the stop already rings and the person can type.

**Not a wait.** A teammate's network host: a teammate in a pane of its own asks to reach a host outside the sandbox.
Its pane draws `Waiting for team lead approval` over its ready composer, and its turn goes on
(`teammate-network-host-2.1.351-100x30.txt`). The approval is the lead's: the lead's pane draws `Network request outside
of sandbox · from the worker agent` and reads as an approval, `Do you want to allow this connection?` with its own
rows, declined by `No, and tell Claude what to do differently` (#5623), so it rings
(`teammate-network-host-lead-2.1.351-100x30.txt`). Noted, not items: its row 2 carries the host (`Yes, and don't ask
again for example.invalid`); the lead's pane reads `draft: true` with the dialog drawn (not looked into); the
teammate's pane reads `idle: true` while its `Running…` is drawn; and after the teammate's command gave up, both panes
kept the request drawn.

**Teammate setup.** Drawn in the lead's pane when it opens a teammate in iTerm2 without the `it2` CLI, the Agent call
waiting at `Initializing…`. `Install it2 now` runs a Python package manager (`uvx`, `pipx` or `pip`) on the person's
machine, and `Use tmux instead` sets the teammate mode, not a one-session allow: both are offered on the dial as
answered on the computer, and only `Cancel` is answered there (#5640). The dial's answer walks Down from the first row,
where the screen opens its cursor, so it is answered only with the cursor there: moved by hand, it reads as open and not
whole in view, so a card told stays as it is and no answer is typed until it is back on the first row (#6250).

**Session goal proposal.** The model's SetGoal tool asks the person to set a goal for the session, or to replace the one
set. Its body is the model's condition and, in the replace form, `Current goal:` and the person's earlier goal: the
question is the screen's title, named by its row, so a condition that pushes the title out of the pane still rings; the
reading carries no body, and a body line is never its title. It rings as soon as it
is drawn: while the turn goes on (`Claude continues with the current work while you decide.`) and after it has ended,
when nothing moves until it is answered, as the dialog holds the prompt box either way. Read only with its footer the
screen's last line.

**Auto mode setup review.** After `/auto-mode-setup` the scan's proposal replaces the prompt box: `Looks good — save it`
saves the model's drafted proposal into the person's settings. When the proposal removes allow rules a second step
follows: `Remove them all` deletes them from the person's user settings, and `Pick which to remove` opens a pick of the
rules that no capture shows and nothing reads. The dial offers the rows without the body, as it offers a permission's.
Those three change the person's settings and are answered on the computer; `Discard and exit` and `Leave them` are
answered from the dial (#5640).
Each step's title is fixed, so a proposal taller than the pane still rings.

**Auto mode default offer.** Drawn at the launch, before the prompt box, when the settings name another default mode.
A pasted message is dropped by it, and a bare Enter answers Yes, which writes the person's settings: read as a
question, it holds every message until it is answered, and No is Down then Enter. Yes is answered on the computer, No
from the dial (#5640). Its No row names the current mode
from Claude Code's own four (`manual mode`, `accept edits`, `bypass permissions`, `plan mode`); the reader matches it
by its start and never carries the mode.

**Auto mode billing notice.** Drawn mid-turn when auto mode's safety check falls back to the billed built-in one; Enter
goes on in auto mode and turns on usage credits. Read as `credits`, by its title and its body's first line, never its
footer, which is assumed.

**Computer use approval.** Drawn in the pane during the turn, as a `request_access` call asks for apps and grants:
`Allow for this session` lets Claude Code control those apps, for up to 24 hours; a one-session allow, it and Deny are
answered from the dial (#5640). Its body names the person's apps and
the grants asked for (`Also requested:`); the dial offers the rows without them. A request for more apps than the pane
holds pushes the title out, and still rings. The same wait line may stand for its neighbour `Take over the screen?`
(88130543), which no fixture shows and nothing reads. The binary's `Claude wants to use these apps` (85151774, the
lister's `need:d422aa8f`) sits among the computer-use module's literals, apart from the dialog's own strings (the
88131xxx cluster), and where it is drawn is unknown, so the ledger does not map it.

**Cloud launch question.** `claude --cloud` asks in the local pane before its cloud session starts, and the session
waits for the answer; `claude -p --cloud` cannot ask and fails. The fixture is the hooks question: `Yes, run hooks for
cloud sessions` runs the person's hooks for each cloud session started from this machine, a lasting setting answered on
the computer; its two No rows are answered from the dial (#5640). Its body lists those hooks;
the dial offers the rows without them. The other launch questions (this machine's MCP servers, plugins, settings, a
folder on the computer, a removed computer, the unattended-serving consent) share its shape, a Claude Code title over
`Yes, …` / `No, …` / `Not now` rows, with rows of their own: none has a fixture, and nothing reads them.

**Computer use on/off choice.** Drawn in the session's pane as computer use is enabled from `/mcp` (computer-use, then
Enable) or a mod asks for it. `Turn on` writes the person's settings and `Turn off computer use in all projects` turns
it off for every project on the machine: both answered on the computer, and only `Not now` from the dial, Down, Down,
then Enter (#5648). Its body says what computer use may do (control the allowed apps, take screenshots); the dial
offers the rows without it. No fake reaches it, so its fixture is from source. A pane too short for the whole question
may draw `This terminal is too small to show the whole question. Make it larger or the font smaller to turn computer
use on.` in its place, perhaps without `Turn on`. That form is unseen, so it is read by the whole notice, one fixed
string, over its footer (#5648): under the title, or at the top of a pane that cuts the rule or the title with it, with
nothing under it but its rows, and read on across the lines a narrow pane wraps it onto. Its rows are never read, and
the dial is offered all three, each answered on the computer, so nothing is sent over rows the person cannot see. The
notice wins over rows drawn under it; lower in another screen, as a goal the model proposes, or first in one cut at its
top, it is that screen's body, and that screen reads as itself.

**Ultraplan cloud choice.** Drawn in the session's pane as a prompt runs `/ultraplan`, before any cloud session starts.
At 2.1.351 `/ultraplan` is held back by a server-side gate, so no capture shows it, and no string names its rows: their
number, labels and order are unknown, and the fixture draws three `<row>`. It is read by its title over its footer
alone (#5648), the title at the top of the screen: no row, cursor or count is read, and the dial is offered one fixed
row, `Choose`, answered on the computer. So it rings, and nothing is sent from the dial. A pane too short for its title
reads nothing, and the title lower in another screen is that screen's body. Its fixture is from source; once the
server gate opens, a real capture replaces it and fixes the rows.

**Remote Control send choice.** Drawn in the session's pane when `/send-to-project` finds Remote Control off. `Turn on
Remote Control and send` turns Remote Control on, a lasting setting, and sends the session to a Claude Project: answered
on the computer, and only `Not now` from the dial, Down, then Enter (#5648). Its body says why Remote Control is needed;
that line may be the confirm step's, so the reader reads the screen the same without it, and the dial offers the rows
without it. No fake reaches it, so its fixture is from source. The steps after it wait on the person too, each a wait
line of its own, grandfathered with no fixture and read by nothing: `confirm: turning Remote Control on to send`
(103550169), `choose: the project this session is sent to` (103553669) and `confirm: the message sent to the project`
(103553458), linux-x64 offsets.

## Question dialogs (#4872)

Each `question-*` file is Claude Code's AskUserQuestion dialog in its fullscreen renderer, which keeps no history: in a
pane shorter than the dialog, the dialog's top is gone. A dialog is **cut** when its question line is not on screen,
**whole** when it is. Per version and shape there is the tallest cut capture among 12, 14, 16 and 20 rows and the
shortest whole one.

Source: the real Claude Code binary, with an isolated `HOME` (its own `.claude`, `{"tui":"fullscreen"}`), in a private
tmux server, against a local stub of the Messages API that answers the prompt `Q:<scenario> now` with one scripted
AskUserQuestion call. No account, no network. The stub's scenarios:

- `real2`, `real3`, `real4`: `Which cache should the session store use?` (header `Cache`), single choice, the first 2,
  3 or 4 of `Redis`, `Postgres`, `In-process`, `Measure first`, each with a description of about 200 characters.
- `m4n`: `real4`'s options, multiple choice, question `Which caches should the session store try?`.
- `t2r`: two questions, `real4`'s (header `Cache`) and `Which queue should the jobs use?` (header `Queue`, four options
  of the same length).
- `huge`: a question of about 450 characters over four options whose labels wrap and whose descriptions run about 550
  characters.

| File | Claude Code | Renderer | Columns × rows | Scenario | Dialog |
|---|---|---|---|---|---|
| question-2opt-2.1.327-60x16.txt | 2.1.327 | fullscreen | 60 × 16 | real2 | cut |
| question-2opt-2.1.327-60x17.txt | 2.1.327 | fullscreen | 60 × 17 | real2 | whole |
| question-3opt-2.1.327-60x20.txt | 2.1.327 | fullscreen | 60 × 20 | real3 | cut |
| question-3opt-2.1.327-60x22.txt | 2.1.327 | fullscreen | 60 × 22 | real3 | whole |
| question-4opt-2.1.327-60x20.txt | 2.1.327 | fullscreen | 60 × 20 | real4 | cut |
| question-4opt-2.1.327-60x27.txt | 2.1.327 | fullscreen | 60 × 27 | real4 | whole |
| question-multi-2.1.327-60x20.txt | 2.1.327 | fullscreen | 60 × 20 | m4n | cut |
| question-multi-2.1.327-60x28.txt | 2.1.327 | fullscreen | 60 × 28 | m4n | whole |
| question-tabs-2.1.327-60x20.txt | 2.1.327 | fullscreen | 60 × 20 | t2r | cut |
| question-tabs-2.1.327-60x27.txt | 2.1.327 | fullscreen | 60 × 27 | t2r | whole |
| question-2opt-2.1.337-60x16.txt | 2.1.337 | fullscreen | 60 × 16 | real2 | cut |
| question-2opt-2.1.337-60x17.txt | 2.1.337 | fullscreen | 60 × 17 | real2 | whole |
| question-3opt-2.1.337-60x20.txt | 2.1.337 | fullscreen | 60 × 20 | real3 | cut |
| question-3opt-2.1.337-60x22.txt | 2.1.337 | fullscreen | 60 × 22 | real3 | whole |
| question-4opt-2.1.337-60x20.txt | 2.1.337 | fullscreen | 60 × 20 | real4 | cut |
| question-4opt-2.1.337-60x27.txt | 2.1.337 | fullscreen | 60 × 27 | real4 | whole |
| question-4opt-2.1.337-80x20.txt | 2.1.337 | fullscreen | 80 × 20 | real4 | cut |
| question-multi-2.1.337-60x20.txt | 2.1.337 | fullscreen | 60 × 20 | m4n | cut |
| question-multi-2.1.337-60x28.txt | 2.1.337 | fullscreen | 60 × 28 | m4n | whole |
| question-tabs-2.1.337-60x20.txt | 2.1.337 | fullscreen | 60 × 20 | t2r | cut |
| question-tabs-2.1.337-60x27.txt | 2.1.337 | fullscreen | 60 × 27 | t2r | whole |
| question-typed-2.1.337-60x12.txt | 2.1.337 | fullscreen | 60 × 12 | huge, `please look at the logs first` pasted into its free-text row | cut |
| question-2opt-2.1.339-60x12.txt | 2.1.339 | fullscreen | 60 × 12 | real2 | cut |
| question-2opt-2.1.339-60x13.txt | 2.1.339 | fullscreen | 60 × 13 | real2 | whole |
| question-3opt-2.1.339-60x16.txt | 2.1.339 | fullscreen | 60 × 16 | real3 | cut |
| question-3opt-2.1.339-60x19.txt | 2.1.339 | fullscreen | 60 × 19 | real3 | whole |
| question-4opt-2.1.339-60x20.txt | 2.1.339 | fullscreen | 60 × 20 | real4 | cut |
| question-4opt-2.1.339-60x24.txt | 2.1.339 | fullscreen | 60 × 24 | real4 | whole |
| question-multi-2.1.339-60x20.txt | 2.1.339 | fullscreen | 60 × 20 | m4n | cut |
| question-multi-2.1.339-60x26.txt | 2.1.339 | fullscreen | 60 × 26 | m4n | whole |
| question-tabs-2.1.339-60x20.txt | 2.1.339 | fullscreen | 60 × 20 | t2r | cut |
| question-tabs-2.1.339-60x24.txt | 2.1.339 | fullscreen | 60 × 24 | t2r | whole |
| question-huge-2.1.339-60x12.txt | 2.1.339 | fullscreen | 60 × 12 | huge | cut |

2.1.339 scrolls a cut dialog's options under `↑ N more lines` as the person moves down, but never keeps its question
line on screen over them (60 × 12, `real4`, Down pressed three times), so no capture shows a question over a list whose
first option is cut. 2.1.339 names its free-text row `Type something else`; earlier versions `Type something.`

## Question dialogs since 2.1.339 (#6158)

Each `ask-*-2.1.357-*` file is the dialog as 2.1.357 draws it, and 2.1.358 the same. 2.1.339 draws it too, its footer in
capitals (`Enter to select · Esc to cancel`). Right under the dialog's one rule stands a bold `Ask`: then ` · ` and the
header where the call asks one question, or one tab for each question and `Submit`. The open tab is reversed, and nothing
else tells it; an answered one ends in ` ✔`. The bar is never cut: a full line wraps, and `Submit` can stand alone on the
last. One question that takes several answers has no tabs, only an unnumbered `Submit` row under its options. A narrow
pane drops `↑/↓ to navigate` from the footer first (60 columns), then `←/→ to switch` (43).

Source: the real Claude Code binary under a stand-in model and an isolated daemon in a Linux container (arm64), no
network, by `tmux capture-pane -e -p -J` in 256 colours; `COLORTERM=truecolor` changed nothing inside tmux. Each file is
cut to start at the dialog's rule.

| File | Columns × rows | Shows |
|---|---|---|
| ask-one-2.1.357-80x24.txt, ask-one-2.1.357-43x24.txt | 80 × 24, 43 × 24 | one question |
| ask-many-2.1.357-80x24.txt, ask-many-2.1.357-43x24.txt | 80 × 24, 43 × 24 | one question that takes several answers |
| ask-many-on-submit-2.1.357-80x24.txt, ask-many-on-submit-2.1.357-43x24.txt | 80 × 24, 43 × 24 | the same with one ticked, the cursor on its `Submit` row |
| ask-first-2.1.357-80x24.txt, ask-first-2.1.339-80x24.txt, ask-first-2.1.339-43x24.txt | 80 × 24, 43 × 24 | two questions, the first open, nothing answered |
| ask-second-2.1.357-80x24.txt, ask-second-2.1.357-60x24.txt, ask-second-light-2.1.357-80x24.txt | 80 × 24, 60 × 24 | the second open, the first answered; `light`: the light theme |
| ask-first-again-2.1.357-80x24.txt | 80 × 24 | back on the first after its answer, its option drawn `1. Tea ✔` |
| ask-submit-2.1.357-80x24.txt, ask-submit-2.1.357-60x24.txt, ask-submit-2.1.357-43x24.txt, ask-submit-light-2.1.357-80x24.txt, ask-submit-2.1.339-80x24.txt, ask-submit-2.1.339-43x24.txt | 80 × 24, 60 × 24, 43 × 24 | the Submit tab, both answered |
| ask-three-second-2.1.357-80x24.txt | 80 × 24 | three questions, the second open |
| ask-four-first-2.1.357-43x24.txt, ask-four-second-2.1.357-43x24.txt, ask-four-third-2.1.357-43x24.txt, ask-four-fourth-2.1.357-43x24.txt | 43 × 24 | four questions, each open in turn, the bar on two or three lines |
| ask-four-submit-2.1.357-43x24.txt | 43 × 24 | their Submit tab, the bar on three lines |

### Their Submit tab before 2.1.339

The last step of a call with several questions, or with one that takes several answers, under the older bar
`←  ☒ Drink  ☒ With  ✔ Submit  →`: the open tab filled, a bold `Review your answers`, each question with its answer, and
two rows, with nothing under them. Up to 2.1.326 `Ready to submit your answers?` stands over the rows; 2.1.327 dropped it,
and 2.1.337 draws the same. The same source and cut as above.

| File | Columns × rows | Shows |
|---|---|---|
| ask-submit-2.1.326-80x24.txt | 80 × 24 | two questions, both answered, with `Ready to submit your answers?` |
| ask-submit-2.1.327-80x24.txt | 80 × 24 | the same without that line |
| ask-submit-2.1.337-80x24.txt, ask-submit-2.1.337-60x24.txt, ask-submit-2.1.337-43x24.txt | 80 × 24, 60 × 24, 43 × 24 | the same |
| ask-many-submit-2.1.337-80x24.txt, ask-many-submit-2.1.337-60x24.txt, ask-many-submit-2.1.337-43x24.txt | 80 × 24, 60 × 24, 43 × 24 | one question that takes several answers, one ticked |
| ask-first-2.1.337-80x24.txt | 80 × 24 | two questions, the first open, nothing answered |

## Other captures

| File | Claude Code | Columns × rows | Shows | From |
|---|---|---|---|---|
| capped-draft-2.1.339-100x27.txt, capped-draft-2.1.339-60x40.txt | 2.1.339 | 100 × 27, 60 × 40 | a long draft in a prompt box capped to the rows it has | #4815 |
| capped-draft-renamed-2.1.339-100x27.txt, capped-draft-renamed-2.1.339-60x40.txt | 2.1.339 | 100 × 27, 60 × 40 | the same, in a renamed session | #4834 |
| shell-draft-2.1.358-80x24.txt, draft-shell-words-2.1.358-80x24.txt | 2.1.358 | 80 × 24 | `ls -la` typed in shell mode (`!`), and in its own prompt box (in a container with no network) | #6394 |
| pasted-lines-2.1.358-80x24.txt, pasted-lines-again-2.1.358-80x24.txt | 2.1.358 | 80 × 24 | four lines pasted, drawn as `[Pasted text #1 +3 lines]` over `paste again to expand`, and the same pasted again: the label opened, one copy in the box (in a container with no network; so with 30 and 700 lines, and one line of 899 and of 14,999 letters) | #6394 |
| multiline-draft-dialog-words-2.1.339-100x30.txt | 2.1.339 | 100 × 30 | a draft whose rows read as a dialog's words | #4820 |
| tall-draft-bypass-2.1.337-60x12.txt | 2.1.337 | 60 × 12 | the visible rows of a draft taller than the pane, classic renderer, bypass mode: its footer wrapped, `◐ medium · /effort` on a row of its own (captured as the question dialogs above, its `❯` row left in the history) | #4872 |
| renamed-session-2.1.317-120.txt, renamed-session-2.1.317-60.txt | 2.1.317 | 120, 60 columns | a renamed session's prompt box | #2786 |
| usage-limit-menu-2.1.346-100x30.txt, usage-limit-menu-2.1.346-80x24.txt, usage-limit-menu-2.1.346-60x20.txt | 2.1.346 | 100 × 30, 80 × 24, 60 × 20 | the menu Claude Code draws as a turn ends on a weekly usage limit (`What do you want to do?`, Enter picks), classic renderer | #5324 |
| autoblock-2.1.347-100x30.txt, autoblock-ticked-2.1.347-100x30.txt, autoblock-2.1.347-60x30.txt | 2.1.347 | 100 × 30, 60 × 30 | Claude Code's own safety prompt on `rm -rf "$X"/*` in bypass mode, never answered: a `│` reason and a `⚠ … will automatically block this request in 2:00, …` notice whose clock ticks each second; the two 100-column captures are two ticks (2:00, 1:57) of one dialog, and at 60 columns the clock starts the notice's second line (1:56). Captured with `-S -60` | #5599 |
| limit-wait-2.1.353-transcribed.txt | 2.1.353 | 80 columns | Claude Code's own wait for a weekly limit's reset under an empty prompt (`Continuing automatically at 6pm · esc to cancel`), after three prompts each answered with the limit: no turn runs. Transcribed from a real run's pane as plain text, its blank rows dropped | #5661 |
| limit-wait-2.1.354-80x24.txt | 2.1.354 | 80 × 24 | the same wait in 2.1.354, which adds `∷ Usage limit reached · set to continue automatically at 6pm` above the prompt and wraps the footer's line after `/usage-credits to`. The real run's pane as saved, its time zone written UTC | #5661 |

The usage-limit captures come from the same binary, `HOME` and private tmux server, signed in with a stub subscription
token, against a stub that answers every message request `429` with a subscription's unified-limit headers: status
`rejected`, representative claim `seven_day`, reset 80 hours ahead, `TZ=UTC`. A five-hour limit at that version arms an
automatic continue instead, under a ready prompt box, and draws this menu only for `/rate-limit-options`. The banner's
working folder is written `~/work`.

## Launch dialogs (#5479)

| File | Claude Code | Columns × rows | Shows |
|---|---|---|---|
| trust-2.1.347-100x30.txt, trust-2.1.347-80x24.txt, trust-2.1.347-60x20.txt | 2.1.347 | 100 × 30, 80 × 24, 60 × 20 | the folder's trust (`Quick safety check: …`, `No, exit` highlighted), in a folder Claude Code has not seen |
| sign-in-2.1.347-100x30.txt, sign-in-2.1.347-80x24.txt, sign-in-2.1.347-60x20.txt | 2.1.347 | 100 × 30, 80 × 24, 60 × 20 | the login method (`Select login method:`), in a home with no sign-in |

Source: the installed Claude Code binary, launched fresh at each size in a private tmux server, with a throwaway `HOME`
and `CLAUDE_CONFIG_DIR` and nothing signed in; nothing is sent to a model. The login method follows the theme picker,
taken at its default. For the trust dialog the throwaway config marks onboarding done, so the folder's trust comes
first. Each dialog was left with Esc or Ctrl-C, never answered. The working folder is written `<home>/work`. At 60
columns the trust question wraps after `created or one`.

## Claude Code 2.1.351 captures (#5622)

Source: `@anthropic-ai/claude-code-darwin-arm64@2.1.351`, the npm `latest` on 2026-12-17, its `claude` binary run from a
scratch copy, never the installed one. Each capture ran in:

- a throwaway `HOME` and `CLAUDE_CONFIG_DIR`, its config marking onboarding done, five earlier starts since 2026-12-01
  and, but for the trust captures, the folder trusted;
- a private tmux server;
- a local stub of the Messages API, with fake keys or tokens passed by env only (`CLAUDE_CODE_OAUTH_TOKEN`, or
  `ANTHROPIC_API_KEY` for the API key screen), and no network but the machine's own;
- a logging stand-in for `open` and `BROWSER`, so no page was opened.

The machine-wide managed-settings path was never written. Format: `tmux capture-pane -p -e -J -S -100`, SGR kept.
A screen was left with Esc or Ctrl-C, never answered. Redactions: the throwaway home is written `<home>` (the banner's
`~/work` as drawn), a key as `x`s of its length, and a process id as `<pid>`. At 60 × 20 the teammate prompt's folder
took the two lines under its row 2: it is written `<home>/work` on the first.

| File | Columns × rows | Shows | Reached by |
|---|---|---|---|
| trust-2.1.351-100x30.txt | 100 × 30 | the folder's trust | a folder the config does not mark trusted |
| mcp-approve-one-2.1.351-{100x30,80x24,60x20}.txt | 100 × 30, 80 × 24, 60 × 20 | approval of one new MCP server | a `.mcp.json` in the folder naming one server |
| mcp-approve-several-2.1.351-{100x30,80x24,60x20}.txt | the same | the pick of three new MCP servers | a `.mcp.json` naming three |
| claudemd-external-imports-2.1.351-{100x30,80x24,60x20}.txt | the same | `Allow external CLAUDE.md file imports?` | the folder's CLAUDE.md importing a file in the home, outside the folder |
| bypass-warning-2.1.351-{100x30,80x24,60x20}.txt | the same | the bypass-permissions warning | `--dangerously-skip-permissions` in a home that never accepted it |
| apikey-approve-2.1.351-{100x30,80x24,60x20}.txt | the same | `Detected a custom API key in your environment` | a fake `ANTHROPIC_API_KEY` neither approved nor refused before |
| fullscreen-offer-2.1.351-{100x30,80x24,60x20}.txt | the same | `Try the new fullscreen renderer?` | a home's first start past its launch dialogs, in the classic renderer: each home that got that far recorded the offer, and none stopped at a trust, `.mcp.json` or imports dialog did |
| cross-session-held-2.1.351-{100x30,80x24,60x20}.txt | the same | `Held message from another session` | a second session in the same home, in another permission mode, sending this one a message; the 80 × 24 and 60 × 20 captures are the 100 × 30 pane resized, so their history keeps the wider rows |
| mcp-elicitation-form-2.1.351-{100x30,80x24,60x20}.txt | the same | an MCP server's form (`… requests your input`) | a fake stdio MCP server whose tool asks for input in form mode |
| mcp-elicitation-url-2.1.351-{100x30,80x24,60x20}.txt | the same | an MCP server's URL to open (`… wants to open a URL`) | the same server's tool asking in URL mode |
| auto-mode-cant-check-2.1.351-100x30.txt | 100 × 30 | `Auto mode can't check actions in this session` | auto mode with requests going through the stub as a gateway that does not pass the safety check; reached at 100 × 30 only |
| autoblock-2.1.351-{100x30,80x24,60x30,60x20}.txt, autoblock-ticked-2.1.351-100x30.txt | 100 × 30, 80 × 24, 60 × 30, 60 × 20 | the safety prompt on `rm -rf "$X"/*`, as 2.1.347's; the ticked capture is a later tick of one dialog | the stub's scripted Bash call, in bypass mode |
| teammate-permission-2.1.351-{100x30,120x34,60x20}.txt | 100 × 30, 120 × 34, 60 × 20 | a teammate's permission prompt in its lead's pane (`Bash command · from the worker agent`) | `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`, the lead starting a teammate that runs a scripted Bash call |
| mcp-signin-midcall-2.1.351-{100x30,80x24,60x20}.txt | 100 × 30, 80 × 24, 60 × 20 | `MCP server "tickets" needs you to sign in to use this tool. Sign in now?` | a fake HTTP MCP server on the machine that answers its tool call 401 |
| usage-limit-menu-2.1.351-{100x30,80x24,60x20}.txt | the same | the usage-limit menu (`What do you want to do?`) | the stub answering `429` with a weekly limit's headers, as for the 2.1.346 captures, then `/rate-limit-options` |
| sandbox-network-blocked-notice-2.1.351-100x30.txt | 100 × 30 | the notice a refused network host leaves, under a ready prompt | the sandbox on with auto-allow off, manual mode, a scripted `curl` to `example.invalid` |

## From source (#5622)

Five screens no capture reached: the account services feed them, and a local stub of the Messages API never does.
Their fixtures are built from the strings of the same `@anthropic-ai/claude-code-darwin-arm64@2.1.351` package's
`claude` binary. Each string's place is its byte offset in that binary:

| File | Strings (byte offset) |
|---|---|
| org-settings-2.1.351-from-source.txt | `Managed settings require approval` (88099536), `Yes, I trust these settings` (88099569), `Approving applies:` (88099653) |
| resume-2.1.351-from-source.txt | `Continue this conversation?` (88100803), `This conversation has been inactive for` (88100741), `Compact, then continue` (88100719), `Usually uses some of your limit now, less later` (88100514), `Your unsent message will still be there after you answer.` (88100457); `Resume this conversation?` (88099879) is no title on screen |
| credits-2.1.351-from-source.txt | `now runs on usage credits. Switch models?` (87901979), `Continue with usage credits` (87901923), `Stay on` (87901969) |
| account-2.1.351-from-source.txt | `Started as` (88594227), `Using` (88594213), `Exit Claude Code` (88593813), `Continue this session as` (88594033), `Continue, and don't ask again for` (88594241), `Change login` (88594275); no title among the strings, so the fixture starts at `Started as <account>` |
| trial-ended-2.1.351-from-source.txt | `What do you want to do?` (88419152), `Your Claude Code trial has ended.` (88419175), `Add funds to continue with usage credits` (88419208), its one row |

The stale reset has no fixture: its `Your usage limit has reset` (81987872) is one line, with no second line of its own.

Layout: a 100 × 30 pane, its strings drawn as their captured siblings draw a dialog (a rule over the dialog, two
spaces in, `❯` on the first row, `enter to confirm · esc to cancel` under it), with a person's values written
`<account>`, `<model>`, `<setting>` and `N`. The layout is assumed, not seen.

## Claude Code 2.1.351 captures (#5640)

Source: the same 2.1.351 binary as [#5622's captures](#claude-code-21351-captures-5622), run from a scratch copy in a
throwaway home, a private tmux server and the local stub of the Messages API, as those were. Format: `tmux capture-pane
-p -e -J -S -100`, SGR kept. Nothing was answered but the setup review's first step, to reach its second. Redactions:
the teammate's throwaway team name is written `session-xxxxxxxx`; the captures show `~/work`, the reserved host
`example.invalid` and the fake GitHub org `rig-fake-org`.

| File | Columns × rows | Shows | Reached by |
|---|---|---|---|
| teammate-setup-2.1.351-{100x30,80x24,60x20}.txt | 100 × 30, 80 × 24, 60 × 20 | `Set up iTerm2 split panes` in the lead's pane, under `Agent(Open a teammate)` at `Initializing…`; at 60 × 20, 25 lines (5 above the pane), the body wraps and the rows do not | `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`, teammate mode `auto` (`--teammate-mode auto`; only `auto` was tried), iTerm2's variables with a fake session id, no `it2`, no `TMUX`, and a fake `tmux` on `PATH` that answers only `-V`, so no tmux server was reached; the lead's scripted Agent call names a teammate. The default mode runs the teammate in process and draws nothing, as auto mode does with no `tmux`. Left with Esc |
| teammate-network-host-2.1.351-100x30.txt | 100 × 30 | the teammate's pane: its `curl` still `Running…`, and `Waiting for team lead approval` over its ready `@worker` composer | agent teams on in the rig's own tmux server, `teammateMode: "tmux"`, the sandbox on with `autoAllowBashIfSandboxed: false`, manual mode, an allow rule for the scripted `curl -sS -m 5 https://example.invalid/`; the lead starts a teammate `worker` that runs it. Split at 100 columns from a 143-column window |
| teammate-network-host-lead-2.1.351-100x30.txt | 100 × 30 | the lead's pane at the same moment: `Network request outside of sandbox · from the worker agent`, `Do you want to allow this connection?`; its scrollback keeps the lead's first render at the window's 334 columns, from before the split | the same run, the lead's pane 100 columns in a 334-column window |
| auto-mode-setup-review-2.1.351-{100x30,80x24,60x20}.txt | 100 × 30, 80 × 24, 60 × 20 | `Review proposed auto-mode setup` (88134870): the drafted environment, carve-outs, blocks and notes, the rows `Looks good — save it` and `Discard and exit`, `enter to confirm · esc to cancel`; at 80 × 24 and 60 × 20 `↑ 2 more lines` and `↑ 7 more lines` over the footer | user settings allowing `Bash`, `Bash(rm -rf:*)`, `Bash(git push:*)`, `Bash(npm test:*)` and `Read`; a git repo in `work/` with a fake `rig-fake-org` origin; Esc on the fullscreen offer, `/auto-mode-setup`, shell history off, Continue; the stub answers the scan's proposal request with a fixed six-key proposal that removes `Bash(rm -rf:*)`. Left with Esc |
| auto-mode-setup-review-flagged-2.1.351-{100x30,80x24,60x20}.txt | the same | `Review rules that skip checks` (88134185): the user settings' `Bash(rm -rf:*)`, the rows `Remove them all`, `Pick which to remove` and `Leave them`, `enter to confirm · esc to skip`; at 100 × 30 the banner is drawn twice, a redraw no spec reads | the same run, after `Looks good — save it`, which wrote only the throwaway home's settings. Left with Esc |
| auto-mode-default-offer-2.1.351-{100x30,80x24,60x20}.txt | the same | `Make auto mode your default permission mode?` (88118469), its body, the rows `Yes, set auto mode as my default permission mode` (88118513) and `No, keep manual mode`, `enter to confirm · esc to decline` | a first start in a throwaway home, Ctrl-C, `{"permissions":{"defaultMode":"default"}}` in its `settings.json`, the pane respawned and captured before any key |
| auto-mode-default-offer-paste-2.1.351-100x30.txt | 100 × 30 | the same, its footer `Not answered yet · ↑/↓ to choose · esc to decline`; the pasted text is drawn nowhere | the same, then `hi Q:hello` pasted with `paste-buffer -p` |
| auto-mode-default-offer-2.1.358-{42x39,36x30,30x40}.txt | the same | the same, at a phone's width (#6250): the title and the first row over two lines, and under 40 columns the footer too | Claude Code 2.1.358 in a container with no network, `{"permissions":{"defaultMode":"default"}}` in its `settings.json`, in a new folder trusted by the phone's Continue, the agent restarted at that size and captured before any key |
| auto-mode-default-offer-paste-2.1.358-42x20.txt | 42 × 20 | the same, its footer `Not answered yet · ↑/↓ to choose · esc to decline` over two lines | the same, then `hi Q:hello` pasted with `paste-buffer -p` |

## From source (#5640)

Built from the strings of the same `@anthropic-ai/claude-code-darwin-arm64@2.1.351` package's `claude` binary, read as
bytes, never run. Each string's place is its byte offset in that binary:

| File | Strings (byte offset) |
|---|---|
| binary-runs-2.1.351.txt | Not a screen: slices of the binary's printable runs that `waitingScreens/claudeWaitLines.spec.ts` reads, one a line as `<offset> <text>`, about 120 bytes either side of each wait line it pins, the two prose runs it reads as none (79989476, 81942708) and a run where each glued line's last word stands alone. Its wait lines: `Teammate setup needs your input` (81943670), `choose: install the iTerm2 integration or use tmux` (81943596), `Claude proposed a session goal` (81942779), `Claude wants to use your computer` (81947484), `choose: allow or deny the computer-use action` (81947517), `Waiting for leader to approve network access to` (81995864), `Your cloud session needs an answer before it can start` (81947283), `Auto mode setup is ready for review` (81947196), `Auto mode setup flagged some permission rules for review` (81942350), `choose: make auto mode the default permission mode` (81944281), `Auto mode has a classifier billing notice to acknowledge` (81947428), `A message from another session needs your approval` (81944201), `A hook run for this remote session requires confirmation` (81943473), `choose: run ultraplan in the cloud` (81942494), `choose: turn computer use on, turn it off, or not now` (81942528), `choose: turn on Remote Control and send, or not now` (81184502). The hook's slice drops its run's last byte, a space |
| session-goal-proposal-2.1.351-from-source.txt | `Claude proposes a goal` (88141181), the body `Approving sets this as the session goal, like running /goal: after each turn a separate check decides whether the condition is met, and Claude keeps working until it is.` (88141012) and `Claude continues with the current work while you decide.` (88141564), its one row `Set this goal` (88141620); the model's condition is written `<condition>`. Assumed, not seen: the layout (#5622's above), the body's order, the row's number (drawn unnumbered, nothing reads it), the footer, and nothing drawn under the footer (the reader reads it only as the screen's last line). Not drawn: the after-turn line `Claude has finished its current work — approving starts it working again, toward this goal` (UTF-16, 88141384), `dismiss without setting it` (88141203). The replace form, `Claude proposes replacing the goal` (88141350), `Replace the goal` (88141229), `Current goal:` (88141266) and `dismiss this proposal` (88141245), has no fixture: the reader's spec draws it inline |
| auto-mode-billing-notice-2.1.351-from-source.txt | `Auto mode switched to its built-in safety check for this session` (86148919), `You can keep working. The built-in check reviews actions before they run. It sends extra requests to Claude, which are paid for like the rest of your work.` (86149185), `We're changing auto mode to no longer charge for classifier requests in Claude Code.` (86149381), `However, this session isn't eligible because your requests go through ` (86148807) and `, which isn't compatible with this update.` (86148877) with the gateway written `<host>`, `To fix it and access the new version of auto mode, ask your gateway to implement: ` (86148725) with its URL (81102272), `By continuing, you agree to turn on usage credits per our Help Center:` (81947358) with its URL (81102345). Assumed, not seen: the layout (`auto-mode-cant-check-2.1.351-100x30.txt`'s), the footer `enter to continue in auto mode · esc to cancel` (in no string; from `acknowledge the classifier billing notice (Enter continues in auto mode)`, 81184430), and the body: the gateway variant with the usage-credits agreement is one guessed variant of the billing state. That this title is the billing notice rests on the strings' cluster (86148639-86149511), its close `continue_unacknowledged` (86153667) and the key `autoModeClassifierBillingNoticeAcknowledgedAt` (78021293), not on code |
| computer-use-approval-2.1.351-from-source.txt | 100 × 30. The title `Claude wants these permissions` (88131673), two apps written `<app>`, `Also requested:` (88131283) with `Read your clipboard` (88130237) and `Write to your clipboard` (88130256), `This approval lasts up to 24 hours.` (88131793), and the rows `Allow for this session` (87903589) and `Deny, and tell Claude what to do differently` (88131239). Its wait line is `Claude wants to use your computer` (81947484), with `choose: allow or deny the computer-use action` (81947517) and the key `computer_use_approval` (81930520) among the permission keys. Assumed, not seen: the layout (#5622's above), the body's order, the rows unnumbered, and `Allow for this session` as its allow row, a shared string first stored beside the memory-read strings. `Claude wants to use these apps` (85151774) sits among the computer-use module's literals, apart from the dialog's own strings (the 88131xxx cluster); where it is drawn is unknown, and nothing reads it |
| cloud-launch-question-2.1.351-from-source.txt | 100 × 30. The hooks question (`launch_hooks`, 88306969): the title `Run this machine's hooks for cloud sessions?` (88307876), the body (88308075) wrapped at 100 columns, `Hooks from this machine: ` (88308959) with one hook written `<hook>`, `Not now: no hooks run until you say yes.` (88307935), and the rows `Yes, run hooks for cloud sessions` (88308527), `No, don't run hooks for cloud sessions` (88307785) and `Not now` (a shared string). Its wait line is `Your cloud session needs an answer before it can start` (81947283), with the key `cloud_launch_question` (81947337) and `answer: a question before the cloud session starts` (81946892); `claude -p --cloud` fails with `Error: the session is waiting on a question this run cannot answer; open it to answer: ` (88664289). Assumed, not seen: the layout, the rows unnumbered and in that order, and `Not now` as its last row |

## From source (#5648)

Built from the strings of the `@anthropic-ai/claude-code-linux-x64@2.1.351` package's `claude` binary, read as bytes,
never run. Each string's place is its byte offset in that binary, not the darwin-arm64 one #5640's offsets are in:

| File | Strings (byte offset) |
|---|---|
| computer-use-toggle-2.1.351-from-source.txt | 100 × 30, in #5622's layout. The title `Turn on computer use?` (103556300); the body `Claude can do anything the apps you allow can do, including changing or deleting files anywhere on your computer. Some actions can’t be undone.` (UTF-16, 103556822; U+2019), `It can make mistakes or be tricked by websites and docs.` (103555997) and `Claude takes screenshots as it works, even if your device is locked, and saves them with your conversation. Close anything sensitive.` (103556167); the rows `Turn on` (no string of its own, named by `Computer use enable refused: no Turn on in its dialog`, 109318859), `Turn off computer use in all projects` (103565851) and `Not now` (a shared string), in the order of the wait line `choose: turn computer use on, turn it off, or not now` (103549266). Not drawn: `This terminal is too small to show the whole question. Make it larger or the font smaller to turn computer use on.` (103556053) and the way in, `Computer use still needs your OK. Run /mcp, choose computer-use, then Enable.` (103566290). Tried on the rig (2.1.351 darwin-arm64, fakes): `/mcp` lists no server, so Enable is never reached. Assumed, not seen: the layout, the body's order and its two paragraphs, the rows unnumbered, the footer `enter to confirm · esc to cancel` and the cursor on `Turn on`; whether a short pane draws the rows or the notice, and at which sizes |
| computer-use-toggle-too-small-2.1.351-from-source.txt | 60 × 20, in #5622's layout, from computer-use-toggle-2.1.351-from-source.txt's strings: the title `Turn on computer use?` (103556300); in the body's place the notice `This terminal is too small to show the whole question. Make it larger or the font smaller to turn computer use on.` (103556053), wrapped at 56 columns; the rows `Turn off computer use in all projects` (103565851) and `Not now` (a shared string). Assumed, not seen: that a short pane draws the notice in the body's place; the layout; the rows drawn under it, two without `Turn on`, unnumbered, the cursor on the first; the footer `enter to confirm · esc to cancel`; nothing under the footer |
| ultraplan-cloud-choice-2.1.351-from-source.txt | 100 × 30, in #5622's layout. The title `Run ultraplan in the cloud?` (106323881), alone in a pool of status strings beside `ultraplan needs your input` (106323580), not in the launch cluster. Not drawn: `ultraplan-choice` (108822330) and `This will try to clone your git remote and fall back to uploading this repository.` (108822346), drawn perhaps in one case only (`run_with_upload_notice`, beside `tengu_ultraplan_dialog_choice`, near 106288220); the `ultraplan-launch` step's strings (108822428-108822583: `Loading…`, `turn off Remote Control and run in a cloud session`, `More information: `, `Proceed?`, `This turns off Remote Control for this session.`, `Prompt (sent from a connected channel): `), whose words apply only while Remote Control is on; `Refine local plan` (106288220), among launch-failure codes, not rows. Tried on the rig (fakes): `/ultraplan` is `Unknown command`. Assumed, not seen: the prompt box over the dialog, empty; the layout, with no body; the rows, three `<row>` unnumbered, the spec's guess; the cursor on the first; the footer `enter to confirm · esc to cancel`, in no string of the launch cluster |
| remote-control-send-choice-2.1.351-from-source.txt | 100 × 30, in #5622's layout. The title `Remote Control is off, so this session can’t be sent` (102786204; U+2019, read from the bytes); the body `/send-to-project needs Remote Control so a Claude Project can read this session.` (102786343, after its key `continue_in_projects_remote_control`, 102786308); the rows `Turn on Remote Control and send` (102786173, after its key `remote_callout`, 102786159) and `Not now` (no run of its own: 14 hits, each inside a longer string), in the order of the wait line `choose: turn on Remote Control and send, or not now` (102455079), which names row 0 verbatim. Not drawn, the flow's other strings: `send_to_project_remote_control_offer` (98901035), `offers_send_to_project` (102786536), `What should the message say?` (102786423), `Choose Send again to confirm.` (102786479) and the outcome `Remote Control stays off, so nothing was sent: a project reads this session through it.` (107545928). Siblings, grandfathered: `confirm: turning Remote Control on to send` (103550169), `choose: the project this session is sent to` (103553669), `confirm: the message sent to the project` (103553458). Assumed, not seen: the layout, the body as one line of its own, the rows unnumbered and in the wait line's order, the cursor on the first row, the footer `enter to confirm · esc to cancel` (no footer string in the cluster), and nothing under the footer |

## Claude Code 2.1.357 captures (#6018)

| File | Claude Code | Columns × rows | Shows |
|---|---|---|---|
| usage-limit-menu-funds-2.1.357-{100x30,80x24,60x20}.txt | 2.1.357 | 100 × 30, 80 × 24, 60 × 20 | the usage-limit menu (`What do you want to do?`) of an account at its weekly limit and out of usage credits: its third row is `Add funds to continue with usage credits`, its error line ends `· out of usage credits`, and at 60 × 20 its wait row wraps after `Dec 26 at` |

Real captures, taken in a throwaway tmux of a real account at its weekly limit, the menu closed with Esc, never
answered. Plain text, no SGR. The banner's folder is written `/tmp/work` and the time zone `Europe/Oslo`. The
`Switch to usage credits` form of #6018 has no capture: no account here drew it, and 2.1.357's binary holds that row
in no string of its own, so its words come from the issue's pane and are pinned in `cli/src/cable/limitMenu.spec.ts`.

## Claude Code 2.1.357 command dialogs (#6063)

| File | Columns × rows | Shows |
|---|---|---|
| permission-ordinary-2.1.357-{100x30,80x24}.txt | 100 × 30, 80 × 24 | `touch ordinary.txt`, no description: the command a row between two dashed rules |
| permission-described-2.1.357-{100x30,80x24}.txt | the same | `touch described.txt` under its description, a row of its own above the box |
| permission-teammate-2.1.357-{100x30,80x24}.txt | the same | a teammate's, headed `Bash command · from the worker agent` |
| permission-rows-2.1.357-{100x30,80x24}.txt | the same | a command of six rows, each behind a `│ ` gutter, and a note under the box |
| permission-long-2.1.357-{100x30,80x24}.txt | the same | one line of 459 letters wrapped by the pane, every row behind the gutter |
| permission-{rows,long}-cut-2.1.357-{100x12,80x10}.txt | 100 × 12, 80 × 10 | the same two after the window shrank: the heading and the box's start out of the pane |
| permission-breaks-2.1.357-100x30.txt | 100 × 30 | `touch real.txt` under a description of four rows, two of them dashed: words of many rows go behind the gutter too |
| permission-{edit,create,notebook}-2.1.357-100x30.txt | 100 × 30 | the other dialogs a card knows: an edit to `notes.txt`, a new `new.txt`, a notebook cell |
| permission-read-2.1.357-100x30.txt | the same | a read outside the folder, `Read file` |
| permission-fetch-2.1.357-100x30.txt | the same | a web fetch of `example.invalid` |
| permission-{search,mcp}-2.1.357-100x30.txt | the same | `Tool use`: a web search, and a stand-in MCP server's tool `fake — Publish Tool: (MCP)` |
| permission-exit-plan-2.1.357-100x30.txt | the same | `Exit plan mode?` under its own `▔` frame |
| permission-{edit,fetch}-2.1.357-60x20.txt, permission-read-2.1.357-80x24.txt | 60 × 20, 80 × 24 | the same in a smaller pane: the blank rows over the dashed rule gone |
| permission-edit-long-2.1.357-80x24.txt | 80 × 24 | an edit to a file in two long folders: the file over two rows behind a `│ ` gutter |
| permission-edit-path100-2.1.357-80x24.txt | 80 × 24 | an edit to a path of 100 letters: the file over two rows behind a `│ ` gutter |
| permission-edit-path160-2.1.357-80x24.txt | 80 × 24 | the same with 159 letters, over three rows |
| permission-edit-path160-2.1.357-100x30.txt | 100 × 30 | the same at 100 columns |
| permission-edit-path-cut-2.1.357-80x24.txt | 80 × 24 | the same with 161 letters: Claude Code cuts its start, `[+1 chars] …` |
| permission-read-path60-2.1.357-80x24.txt | 80 × 24 | a read of a path of 60 letters outside the folder: its "allow reading from" row wraps |
| permission-read-path160-2.1.357-80x24.txt | 80 × 24 | the same with 160 letters: its call and its folder over several rows |
| permission-read-path160-2.1.357-100x30.txt | 100 × 30 | the same at 100 columns |
| permission-create-space-edge-2.1.357-80x24.txt | 80 × 24 | a new file whose path wraps at a space right at the edge: the space isn't drawn |
| permission-create-space-2.1.357-80x24.txt | 80 × 24 | the same with the space two letters in from the edge: the row is broken there |
| permission-powershell-2.1.357-win-{100x30,80x24,60x20}.txt | 100 × 30, 80 × 24, 60 × 20 | Windows: `PowerShell command` with no description (`Run PowerShell command`), the choice cursor `>`, its "always allow access to" folder wrapped. The home is written `D:\Space\test`, letter for letter as long as it was, so the wraps stay |
| permission-powershell-described-2.1.357-win-{100x30,80x24,60x20}.txt | the same | the same with the model's description |
| permission-powershell-rows-2.1.357-win-{100x30,80x24,60x20}.txt | the same | a command over six rows, and Claude Code's warning under the box (`A variable or command inside double quotes … can't be checked before it runs`) |
| permission-reason-variable-2.1.357-100x30.txt | 100 × 30 | `git commit -m "$MSG"`: under the box, why it asks (`A variable in this command can't be checked before it runs`); three rows, no "don't ask again" |
| permission-reason-braces-2.1.357-100x30.txt | 100 × 30 | `echo "${HOME}"`: `A variable in braces in this command can't be checked before it runs` |
| permission-reason-quoted-2.1.357-100x30.txt | 100 × 30 | `echo "$(date)"`: `Quoted text in this command can't be checked before it runs` |
| permission-fetch-long-2.1.357-80x24.txt | the same | a long address: on its own row under `url:` |
| permission-mcp-long-2.1.357-60x20.txt | 60 × 20 | an MCP tool with a long server and tool name: Claude Code cuts the tool's name with `…` |

## Claude Code 2.1.358: a plain web search (#6177)

`DO:WebSearch {"query":"green tea"}` with no rule, in a Harness pane, a stand-in model and a throwaway home. In a pane up
to 96 columns wide Claude Code closes the dialog with `│ This tool: Web Search` under the box; from 97 it draws none
(swept 40 to 120). 2.1.351 and 2.1.357 drew it too; 2.1.345, 2.1.339 and 2.1.326 didn't. At 50 columns and under, the words go
onto a second row behind the gutter. Past two rows they are cut with `…`, and `(ctrl+o to expand description)` is drawn
under them; the call in the box (`Web Search("…")`) holds them all.

| File | Columns × rows | Shows |
|---|---|---|
| permission-search-2.1.358-{43x30,80x30,120x30}.txt | 43, 80 and 120 × 30 | the search: at 43 its words on a second row and the `This tool` row, at 80 the `This tool` row, at 120 neither |
| permission-search-2.1.339-80x30.txt | 80 × 30 | 2.1.339's: no `This tool` row, and its row 2 `Yes, and don't ask again for Web Search commands in …` |

## Claude Code 2.1.358: a read outside the project (#6177)

`DO:Read` of `/tmp/outside/notes.txt`, and of a file 62 letters deep under it, in a Harness pane, a stand-in model and a
throwaway home. Claude Code draws the path in the box as a link to the file (OSC 8, `ESC ]8;id=…;file://<path> ESC \`
… `ESC ]8;; ESC \`). Where the path wraps, each row's part of it is a link of its own to the whole path. 2.1.326, 2.1.339
and 2.1.357 drew it the same in such a pane. The 2.1.357 read captures above hold no link.

| File | Columns × rows | Shows |
|---|---|---|
| permission-read-2.1.358-{43x30,80x30,120x30}.txt | 43, 80 and 120 × 30 | `Read(/tmp/outside/notes.txt)`, its path a link |
| permission-read-{space,accent}-2.1.358-80x30.txt | 80 × 30 | `/tmp/outside/green tea/notes.txt` and `/tmp/outside/thé/notes.txt`: the link's address is the path's file address, `green%20tea` and `th%C3%A9` |
| permission-read-far-2.1.358-{43x30,80x30,120x30}.txt | 43, 80 and 120 × 30 | the long path: over two rows at 43 and 80, a link on each; at 43 its "allow reading from" row over four rows |

## Claude Code 2.1.358: a permission an ask rule raises (#6177)

An `ask` rule in the throwaway home's or project's settings (`Bash(touch:*)`, `WebFetch(domain:example.com)`,
`mcp__mini__echo` of a stand-in MCP server, `WebSearch`, `Edit`, `Read`), in a Harness pane with a stand-in model. Claude
Code says which rule asks and from where: `Rule <rule> from <source> says to ask.`, then `/permissions to update rules`.
The sources are `user settings`, `shared project settings`, `project local settings` and `enterprise managed settings`;
the managed one has no `/permissions` row. Where the rule's row is long it goes behind a `│ ` gutter, and the
`/permissions` row never does. It is drawn:
- under a command's box and a fetch's, between blank rows;
- at the end of an MCP tool's tail, after a blank row and over its `│ This tool:` row;
- right under a search's box.

An edit and a read draw none. The rows are the same as without a rule (a command's `1. Yes`, `2. No`).

| File | Columns × rows | Shows |
|---|---|---|
| permission-ask-rule-{user,project,local,managed}-2.1.358-{43x30,80x30,120x30}.txt | 43, 80 and 120 × 30 | `touch made.txt`, the rule from each source; at 43 over two rows |
| permission-ask-rule-user-light-2.1.358-80x30.txt | 80 × 30 | the same in the light theme |
| permission-ask-rule-fetch-2.1.358-{43x30,80x30,120x30}.txt, permission-ask-rule-fetch-managed-2.1.358-80x30.txt | 43, 80 and 120 × 30 | a fetch of `example.com`; at 43 its host on a second row, not whole without a rule either |
| permission-ask-rule-mcp-2.1.358-{43x30,80x30,120x30}.txt, permission-ask-rule-mcp-project-2.1.358-80x30.txt | the same | the tool `mini — Echo`: after its description, over `│ This tool:` (none at 120) |
| permission-ask-rule-search-2.1.358-80x30.txt | 80 × 30 | a search: right under the box |
| permission-ask-rule-{edit,read}-2.1.358-80x30.txt | 80 × 30 | an edit and a read inside the project: no paragraph |
| permission-sweep-ask-rule-2.1.358-40to120x30.json | 40 to 120 × 30 | `touch` of a 67-letter path whose exact rule asks: the rule's row behind the gutter, broken inside the path at some widths; up to 74 columns the box wraps the command too. The dialog's lines from its frame to its footer |

## Claude Code 2.1.357: a folder's "always allow" row full to its wrap (#6166)

`date >> ran.txt` in a project folder of a chosen length, so that its `Yes, and always allow access to … from this
project` row fills the dialog's wrap. Claude Code drops the space it wraps at, and breaks a folder longer than a row inside
its name: from 74 letters at 80 columns, 54 at 60 and 37 at 43. The rows of 30 are the pane's.

| File | Columns × rows | Shows |
|---|---|---|
| permission-access-edge-2.1.357-{80x30,60x30}.txt, permission-access-edge-light-2.1.357-80x30.txt | 80 × 30, 60 × 30 | the row full to the wrap with `from this`, then `project`: dark and light |
| permission-access-alone-2.1.357-{80x30,43x30}.txt | 80 × 30, 43 × 30 | the folder alone on its row, full to the wrap, then `from this project` |
| permission-access-cut-2.1.357-{80x30,60x30,43x30}.txt | 80 × 30, 60 × 30, 43 × 30 | the folder broken inside its name at the wrap (at 60 over three rows) |
| permission-access-near-2.1.357-80x30.txt | 80 × 30 | the folder alone on its row, one cell short of the wrap |
| permission-sweep-2.1.357-40to120x30.json | 40 to 120 × 30 | the plain card (`/tmp/htmux-…/projects/real`, the auto-mode row) at every width, the dialog's lines from its frame to its footer; 2.1.358 drew the same |

## Claude Code 2.1.357: a question that wraps (#6166)

A question with boxes to tick, 91 letters long, at three widths: Claude Code draws it behind a `│ ` gutter on each of
its lines, under the blank row under its `Ask · Fruits` line. A question of one line has no gutter.

| File | Columns × rows | Shows |
|---|---|---|
| ask-wrapped-2.1.357-{80x30,60x30,43x30}.txt, ask-wrapped-light-2.1.357-60x30.txt | 80, 60, 43 × 30 | the question over two or three gutter rows, its three options and `Type something else` |
| ask-run-2.1.357-{80x30,43x30}.txt | 80, 43 × 30 | a made-up run of 133 letters after `Which of these fruits go with`: broken inside at the gutter's wrap, two cells short of the frame |
| ask-run-alone-2.1.357-{80x30,43x30}.txt | the same | the run first, alone at its row's start |
| ask-tworow-2.1.358-{42x39,48x45}.txt | 42, 48 × 39, 45: the terminals of a 6.1 and a 6.9 inch phone | a made-up answer of two rows over its description (#6254), two cells short of the pane |
| ask-tworow-nodesc-2.1.358-42x39.txt | 42 × 39 | the same answer with an empty description: Claude Code refuses an answer without one |

Real captures of Claude Code 2.1.357 in a throwaway home, in a container with no network, against a stand-in model
that asks for the command; each dialog closed with Esc, never answered. With SGR, as tmux's `capture-pane -e` gives.
## A narrow pane (#6110)

Real captures of Claude Code 2.1.358 (the installed binary) on macOS (arm64), in a private tmux server 40 columns by 24
rows with `focus-events` on: a throwaway `HOME` and `CLAUDE_CONFIG_DIR`, its config marking onboarding done and the work
folder trusted, `ANTHROPIC_BASE_URL` at a local stub of the Messages API that answers each message `Done.`, a fake
`ANTHROPIC_AUTH_TOKEN`, no network but the machine's own, the fullscreen offer answered `Not now`. Format: `tmux
capture-pane -p -e -J -S -100`, as Harness reads a pane (`lib/tmuxCapture.ts`). `-J` joins wrapped rows, so a narrow
pane reaches the reader as Claude Code's own narrow layout, never rows cut from a wider one. Nothing was edited; the work
folder is drawn `~/work`.

| File | Shows | Reached by |
|---|---|---|
| `renamed-session-2.1.358-40x24.txt` | an empty box under the rule named `my-renamed-buddy`, `⏵⏵ auto mode on` under it | `hello` sent, then `/rename my-renamed-buddy` |
| `multiline-draft-2.1.358-40x24.txt` | a draft of two lines in the box | the first line typed with a closing `\`, Enter, then the second |

## Claude Code 2.1.358 Stop on a permission (#6141)

Captured with `tmux capture-pane -e -p`, a plain Bash permission in an 80 × 24 pane. Ctrl-C leaves the dialog as it was,
right after and 2 s later; Esc closes it and ends the turn, the same 2 s later.

| File | Shows |
|---|---|
| stop-permission-2.1.358-80x24.txt | the permission as the Stop comes: `node scripts/check-links.mjs --write report.txt` |
| stop-permission-esc-2.1.358-80x24.txt | right after Esc: `Did not run 1 call`, `Interrupted · What should Claude do instead?`, an idle box |

## Claude Code 2.1.358 as a Stop comes, and a second after its key (#6216)

Captured by the tester with `tmux capture-pane -e -p`, an 80 × 24 pane, a stand-in model, no account, made-up words; only the
folder's name is written over, with one of the same length. Each turn waits on a `sleep`, but in `queued` on the model.

| File | Shows |
|---|---|
| stop-draft, stop-draft-ended | words in the box, and after Esc: the turn over, the words whole. `esc to interrupt` leaves the footer as soon as the box holds a word |
| stop-draft-permission-ended, stop-draft-question-ended | after one Esc at a permission and at a question over the same words (`draft-permission`, `draft-question` below): the dialog closed, the turn over, the words whole. A second Esc 1.5 s later does nothing more |
| stop-draft-plan-ended | after one Esc at a plan waiting behind the same words (`draft-plan` below; a container, a stand-in model): the plan turned down, the turn over by its record, the words whole. A second Esc 2.5 s later does nothing more |
| stop-list, stop-list-closed | the `/` list, drawn over the box in place of the spinner, and after Esc: the list closed, the `/` left, the turn going on |
| stop-vim-insert, stop-vim-normal, stop-vim-ended | Vim's insert mode, after one Esc (insert mode left, the turn going on) and after a second (the turn over) |
| stop-scrolled, stop-scrolled-ended | its own view scrolled up, where the footer alone says that a turn runs, and after Esc |
| stop-queued, stop-queued-next | a message in its own queue, and after Esc: the turn over, the queued message at work as the next turn. Ctrl-C does the same |
| stop-subagents, stop-subagents-ended | its turn over and a sub-agent at work, and after Ctrl-C: `Background agents stopped`. Esc does nothing there |
| stop-scrolled-draft, stop-scrolled-draft-ended | its view scrolled up and words in the box: neither the spinner nor the hint shows. After one Esc the turn is over, the words whole, the view still scrolled up |
| stop-scrolled-draft-notice (80 × 24, 44 × 24), stop-scrolled-draft-hint | the same with a turn running, and on the row right over the box, which Claude Code keeps for its notices, the effort level or a hint cut with `…` (a container, a stand-in model): `Jump to bottom` stays on the row over that one |
| stop-scrolled-draft-band | the same with a mod's band of three rows, which stands between `Jump to bottom` and that row |
| stop-idle-draft-hint (44 × 24, 32 × 24) | no turn running, words in the box, and that hint cut right under the row the last turn ended on |
| stop-scrolled-draft-idle | the same with no turn running, where an Esc does nothing |
| stop-reduced-motion | reduced motion, words in the box: `● Working…` in the spinner's colour, in its place |
| stop-narrow-permission, stop-narrow-question, each with `-ended` (44 × 24) | a permission and a question over words, `accept edits on` in a footer with no room for the hint, and after one Esc (a container, a stand-in model): the turn over, the footer as it was |
| stop-narrow-form, stop-narrow-form-closed, stop-narrow-form-ended (44 × 24) | the same of an MCP server's form: one Esc closes it and the spinner is back within 0.1 s, the next ends the turn |
| stop-form | an MCP server's form open in a turn. Esc closes it and the turn goes on; the next Esc ends the turn |
| stop-subagents-command | a sub-agent at work and a command in the box, the words it can take offered after the cursor in a grey of their own |
| stop-subagents-draft | the same with words in the box, which Ctrl-C only empties: the sub-agent runs on |
| stop-stream-draft (42 × 24 too), stop-stream-draft-ended | an answer streaming, its first paragraph out, with words in the box: no spinner and no hint. After one Esc the turn is over, the words whole |
| stop-stream-vim-insert, stop-stream-vim-normal, stop-stream-vim-ended | the same in Vim's insert mode with an empty box, after one Esc (the hint shows then) and after a second |

## Claude Code 2.1.358 with a long folder in a choice (#6172)

Real captures (`tmux capture-pane -e -p`) of Claude Code in a container, on a stand-in model, in a 43 × 70 pane; nothing was
edited and every name is made up. The folder has about 100 letters, so the choice that names it stands over five lines,
the first and four under it.

| File | Shows |
|---|---|
| permission-long-folder-read-2.1.358-43x70.txt | a read of a file in that folder: three choices |
| permission-long-folder-ls-2.1.358-43x70.txt | a command that lists that folder: four choices |
| permission-long-folder-in-2.1.358-43x70.txt | a command in a project in such a folder: four choices |
| permission-long-folder-agent-{read,ls,in}-2.1.358-43x70.txt | the same three, asked by a background subagent |

## Claude Code 2.1.358 view scrolled up over its dialog (#6144)

Captured by Builder04 with `tmux capture-pane -e -p -J -S -100`, made-up content. With its own view scrolled up, Claude Code
draws ` Waiting for your answer (click) ↓ ` in white on grey (`38;5;231` on `48;5;236`) over the middle of the pane's last
row, whatever that row holds: a blank, a rule, or the dialog's own first row. Before it has seen a mouse report it says
` Waiting for your answer · fn+↓ to scroll ` instead. Enter there only brings the view back to the bottom; the next takes the
dialog's focused row; Esc there closes the dialog, and the turn ends `Interrupted`. A light theme draws it `38;5;16` on
`48;5;255`; with true colour (only with Claude Code's own `CLAUDE_CODE_TMUX_TRUECOLOR=1` inside tmux), `38;2;255;255;255`
on `48;2;50;50;50` dark and `38;2;0;0;0` on `48;2;240;240;240` light.

| File | Shows |
|---|---|
| scrolled-permission-up-2.1.358-{80x24,100x30,43x40}.txt | a permission below the edge, scrolled by the mouse wheel |
| scrolled-permission-pageup-2.1.358-{100x30,43x40}.txt, scrolled-question-pageup-2.1.358-80x24.txt | scrolled by Page Up after a mouse report |
| scrolled-permission-pageup-first-2.1.358-80x24.txt | scrolled by Page Up before any mouse report: the `fn+↓ to scroll` wording over the dialog's first row |
| scrolled-question-up-2.1.358-{80x24,100x30}.txt | an AskUserQuestion below the edge |
| scrolled-{permission,question}-bottom-2.1.358-{80x24,100x30}.txt | the same two, the view back at the bottom |
| scrolled-permission-up-{light,truecolor,light-truecolor}-2.1.358-80x24.txt | a permission below the edge in a light theme, in true colour, and both |
| scrolled-permission-up-own-message-2.1.358-80x24.txt | the notice over one of the person's own message rows: on that row's background, with no escape of its own |
| permission-first-drawn-2.1.358-80x24.txt, permission-redrawn-2.1.358-80x24.txt | one permission as first drawn, and redrawn after a scroll with its rows padded to the pane's width: one mark |

## Claude Code 2.1.358 permission or question over a draft (#6173)

Real captures with a stand-in model and no account, `tmux capture-pane -p -e -J -S -100`, made-up content: a message typed
in the box while the call was held, then the permission or the AskUserQuestion it asked. With a draft in its box, Claude
Code draws the dialog above the box, no row marked `❯`, and in place of its own footer `Send or clear your message to answer
· ctrl+s to stash` on the row right over the box's top rule (two rows at 40 columns). Keys go into the box, not the dialog.
The transcript keeps a blank row over the box, so none of its words sit on that rule. Ctrl+U cleared the box: the dialog
is drawn again as with no draft, `❯` on its first row and its own footer.

| File | Shows |
|---|---|
| `draft-permission-2.1.358-{160x50,100x30,80x24,40x24}.txt` | a Bash permission over the draft `half a made-up sentence` |
| `draft-mcp-form-2.1.358-80x24.txt` | an MCP server's form over the same draft, `esc to decline` in its last row (#6216) |
| `draft-question-2.1.358-{160x50,80x24,40x24}.txt` | an AskUserQuestion over the same draft |
| `draft-{permission,question}-cleared-2.1.358-80x24.txt` | the same two, the box cleared with Ctrl+U |

The row between that sentence and the box is Claude Code's for its notices (#6218; a container, no network, no account, a
stand-in model, tmux 3.3a). In a fresh 2.1.358 the effort level stood there for the first 8 s, a tmux hint for the next 8 s, then
nothing; sending a message brought none back, `/effort <level>` its own for 10 s. All in one grey, `38;5;248`: `○ low`,
`◐ medium`, `● high`, `◉ xhigh`, `◈ max`, each with ` · /effort` behind it, at the right; `◈ max · ultracode · /effort` with ultracode
on, and after `/effort auto` `◐ medium` again. While a notice stands there the sentence is one row, cut with `…` where the pane
is narrow. Every rule of the dialog begins at the pane's first column. A reply's rows are set in by two, whatever it writes,
its `●` alone at the edge, and Claude Code draws `✻ Baked for 1s` between a finished reply and that row.

| File | Shows |
|---|---|
| `draft-permission-effort-2.1.358-{80x24,50x24,40x24,30x24,28x24,24x24}.txt` | a Bash permission over a draft, `◐ medium · /effort` on that row; at 28 and 24 columns the sentence is cut within `message` |
| `draft-question-effort-2.1.358-{80x24,40x24}.txt` | an AskUserQuestion, the same |
| `draft-permission-ultracode-2.1.358-{80x24,40x24}.txt` | `◐ medium · ultracode · /effort` there, and `ultracode` in the box's own rule |
| `draft-permission-notice-2.1.358-{80x24,40x24}.txt` | the tmux hint there |
| `draft-permission-tall-2.1.358-80x24.txt` | a command of 40 lines: the dialog's top is out of sight, ` ↑ 35 more lines` over the sentence |
| `draft-permission-notebook-2.1.358-80x24.txt` | a notebook's cell to change, between two `╌` rules (2.1.209 framed it) |
| `draft-permission-edit-2.1.358-80x13.txt` | an Edit whose foot is out of sight, ` ↓ 7 more lines` over the sentence |
| `draft-permission-mcp-2.1.358-80x24.txt` | a tool of an MCP server, what it says of itself after ` │ ` |
| `draft-question-tabs-2.1.358-80x24.txt` | an AskUserQuestion of two questions, on its first tab |
| `pictures-permission-over-{one,two}-2.1.358-{80x24,40x24}.txt` | the draft one picture's mark, or two |
| `draft-typed-{both,rows}-2.1.358-80x24.txt` | the sentence and the effort line pasted into an idle box, on one row or two |
| `draft-typed-{both,rows}-asked-2.1.358-80x24.txt` | the same under a real permission |
| `draft-reply-{plain,spans,fence}-2.1.358-80x24.txt` | no permission: a reply that writes the whole dialog as text, each row a code span, or a code block |
| `draft-reply-end-2.1.358-{80x24,40x24}.txt` | a reply that ends in the sentence and the effort line, each a code span |

An MCP server's form or URL to open (#6222; the same container, a small stdio server of our own) is drawn over a draft too, and its
sentence ends on one key more: `Send or clear your message to answer · ctrl+s to stash · esc to decline`, cut to one row with a notice
and without. The box cleared, `You can answer in a moment` stands in its place, and within 1.2 s the form is drawn with no box.

| File | Shows |
|---|---|
| `draft-form-2.1.358-80x24.txt` | a form with one text field over a draft, nothing on the notice row |
| `draft-form-effort-2.1.358-{80x24,64x24,40x24,28x24}.txt` | the same, `◐ medium · /effort` on that row; cut from 64 columns down |
| `draft-url-effort-2.1.358-{80x24,40x24}.txt` | a URL to open |
| `draft-form-clearing-2.1.358-80x24.txt` | 0.3 s after Ctrl+U |
| `draft-{form,url}-cleared-2.1.358-80x24.txt` | after it, the form or the URL itself |

A plan to approve (`ExitPlanMode`) is not drawn at all over a draft (#6222; the same container): `Claude has a question for you. It
shows once you send or clear what you're typing.` stands over the notice row, wrapped and never cut, each row from the pane's first
column, in the grey the row above left on. No other dialog gives it: a permission of each kind, an AskUserQuestion and an MCP form
draw themselves over a draft. Cleared or sent, the sentence goes within 20 ms and the plan is drawn 1.5 s later, a permission 0.7 s
later; between them `Waiting for permission…` stands over the box. A mod's band (`AbovePrompt`) stands between the sentence and the
notice row, from the first column too, at any time; with all that is under it the sentence takes half of the pane's rows at most. The
binary has a twin, `Claude has a suggestion for you. …`, which nothing here drew.

| File | Shows |
|---|---|
| `draft-plan-2.1.358-80x24.txt` | a plan that waits behind a draft, nothing on the notice row |
| `draft-plan-effort-2.1.358-{160x50,80x24,40x24,28x24,24x24}.txt` | the same, `◐ medium · /effort` on that row |
| `draft-plan-two-rows-2.1.358-80x24.txt` | a draft of two rows |
| `draft-plan-queued-2.1.358-80x24.txt` | a message queued before the plan |
| `draft-plan-long-2.1.358-80x24.txt` | a conversation longer than the pane: no blank row over the sentence |
| `draft-plan-band-2.1.358-80x24.txt`, `draft-plan-band-tall-2.1.358-{80x24,40x24}.txt` | a mod's band under the sentence, of one row, and of 30 rows, cut to what fits |
| `draft-plan-{clearing,sending}-2.1.358-80x24.txt` | 0.3 s after Ctrl+U or Enter: the sentence gone, the plan not drawn yet |
| `draft-plan-{cleared,sent}-2.1.358-80x24.txt` | the plan itself, after them |
| `draft-reply-line-{plain,span}-2.1.358-80x24.txt` | no plan: a reply that says the sentence, as text or as a code span |
| `draft-typed-line-2.1.358-80x24.txt`, `draft-typed-line-rows-2.1.358-80x24.txt` | the sentence pasted into an idle box, alone and with the effort line |
| `draft-band-2.1.358-80x24.txt`, `draft-band-working-2.1.358-80x24.txt` | the band alone, idle, and over a draft while a turn works |

## Claude Code 2.1.357, its turn over (#6127)

| File | Columns × rows | Shows |
|---|---|---|
| background-shell-2.1.357-{130x40,42x24}.txt | 130 × 40, 42 × 24 | an ended turn whose background command still runs: `· 1 shell ·` in the footer, cut after it at 42 columns |
| background-none-2.1.357-130x40.txt | 130 × 40 | the same turn once the command was killed in Claude Code's own list |
| background-subagent-2.1.357-130x40.txt | 130 × 40 | a sub-agent at work with the lead's turn over |
| background-subagent-waiting-2.1.357-130x40.txt | 130 × 40 | a sub-agent that ended its own turn to wait for its command |
| background-shell-monitor-2.1.357-{130x40,42x24}.txt | 130 × 40, 42 × 24 | a shell and a monitor left: `· 1 shell, 1 monitor ·` in the footer, cut after it at 42 columns |
| background-shell-subagent-2.1.357-{130x40,34x24}.txt | 130 × 40, 34 × 24 | a shell left beside a sub-agent at work: `· 2 background tasks ·` in the footer, cut to `2 backgroun` at 34 columns, where the `Waiting for 1 background agent` row wraps |

Real captures (`tmux capture-pane -e`) of Claude Code in a container, in `/tmp/work` on a stand-in model, with no account. Only the
monitor's task id is written over, with one of the same length.

## Claude Code 2.1.358, a timer among what runs on (#6397)

Its footer says `N background tasks` once a timer (CronCreate) or a sub-agent is among them; a timer alone isn't counted.

| File | Shows |
|---|---|
| background-shell-timer-2.1.358-{130x40,40x40}.txt | an ended turn, a command and a timer left: `2 background tasks`, and `1 shell still running` in the row that ends the turn |
| background-shells-monitor-timer-2.1.358-{130x40,60x40,40x40}.txt | three commands, a monitor and a timer: `5 background tasks` |
| background-shell-timer-subagent-2.1.358-{130x40,40x40}.txt | a sub-agent at work beside them: `Waiting for 1 background agent to finish` |
| background-shell-timer-subagent-waiting-2.1.358-{130x40,40x40}.txt | the sub-agent ended its own turn to wait for its command: `waiting on 1 shell` in the list |
| background-shell-timer-subagent-woken-2.1.358-{130x40,40x40,100x9}.txt, background-shell-subagent-woken-2.1.358-130x40.txt | that command ended and the sub-agent works on, under the same row that ended the lead's turn |
| background-shell-timer-command-2.1.358-130x40.txt | a command of Claude Code's own typed after the turn |
| background-shell-timer-clear-2.1.358-130x40.txt | after `/clear`: its banner alone, the command and the timer left |
| background-shell-timer-bash-2.1.358-40x40.txt, background-shell-timer-bash-draft-2.1.358-130x40.txt | the person's `! sleep 90` at work under the row that ended the turn, with no `esc to interrupt` in a narrow pane or beside words in the box |
| background-shell-timer-skill-2.1.358-130x40.txt | a turn that a skill has begun, `esc to interrupt` beside the count |
| background-shell-timer-stopped-2.1.358-{130x40,40x40}.txt | its next turn stopped with Esc in a tool: `Interrupted` in the place of the row that ends a turn |
| background-shell-timer-subagents-more-2.1.358-100x24.txt | seven sub-agents, the list cut to five and `↓ 2 more`: the one at work isn't drawn |
| background-shell-timer-subagent-picked-2.1.358-130x40.txt | a row of the list picked: `↑/↓ to select` in the count's place |

Real captures (`tmux capture-pane -e`) in a container with no network, in `/tmp/work` on a stand-in model, with no account.

## A question with boxes to tick, asked alone (#6158)

Real captures of Claude Code 2.1.339, 2.1.357 and 2.1.358 (the official Linux arm64 builds) in a Linux container with no network,
beside a Harness daemon, with a stand-in Messages API that asks one `AskUserQuestion` with `multiSelect: true` (made-up
choices Apple, Pear, Plum). tmux 3.4, `TERM=tmux-256color`, no `COLORTERM`; the pane resized before the ask. Format: `tmux
capture-pane -e -p -J -S -100`. Nothing was edited; the work folder is a throwaway one under `/tmp`.

| File | Shows | Reached by |
|---|---|---|
| `ticks-asked-2.1.357-80x24.txt` | the question, no tab bar (`Ask · Fruits`), its unnumbered `Submit` row under the choices | the ask |
| `ticks-asked-2.1.358-{42x39,48x45}.txt` | the same at a 6.1 and a 6.9 inch phone's width, over `space to toggle · esc to cancel` (#6254) | the ask |
| `ticks-at-submit-2.1.357-80x24.txt` | Apple ticked, the cursor on `Submit`, `enter to confirm` | `1`, then Tab |
| `ticks-at-submit-2.1.358-80x24.txt` | the same on 2.1.358 | `1`, then Tab |
| `ticks-at-submit-2.1.339-80x24.txt` | the same on 2.1.339, its footer `Enter to confirm` | `1`, then Tab |
| `ticks-at-submit-2.1.357-60x24.txt` | the same at 60 columns | `1`, then Tab |
| `ticks-at-submit-light-2.1.357-80x24.txt` | the same in the light theme | `1`, then Tab |
| `ticks-typed-at-submit-2.1.357-80x24.txt` | words of one's own in the free-text row's place, `4. [✔] Mango and kiwi`, the cursor on `Submit` | `4`, the words, Enter, then Tab |
| `ticks-two-at-submit-2.1.357-80x24.txt` | Apple and Plum ticked, the cursor on `Submit` | `1`, `3`, then Tab |

## A Submit tab with a question unanswered (#6158)

Real captures of Claude Code 2.1.337, 2.1.339 and 2.1.357, taken as the captures above: two questions in one
`AskUserQuestion` (made-up Drink and With), the Submit tab reached in the terminal with a question left unanswered.

| File | Shows | Reached by |
|---|---|---|
| `gap-asked-2.1.357-80x24.txt` | the first question, its tab open | the ask |
| `gap-at-submit-2.1.357-80x24.txt` | Submit open, `Drink ✔` and `With` with no ` ✔`, `With: Not answered` | Enter on `Tea`, then → |
| `gap-none-at-submit-2.1.357-80x24.txt` | Submit open, both tabs with no ` ✔` | → twice |
| `gap-at-submit-2.1.339-80x24.txt` | the first gap on 2.1.339 | Enter on `Tea`, then → |
| `gap-at-submit-2.1.337-80x24.txt` | `☒ Drink  ☐ With`, `⚠ Some questions are unanswered` | Enter on `Tea`, then → |

## Who asks, by a permission's heading (#6153)

Real captures of Claude Code 2.1.358 and 2.1.209 in a container with no network, a throwaway home and a stand-in Messages API.
Format: `tmux capture-pane -e -p`. Nothing was edited; the work folder is a throwaway one under `/tmp`. Claude Code writes who
asks into the heading, ` · from the <name> agent`, but for 2.1.209's network request, and nothing beside the lead's.

| File | Shows |
|---|---|
| permission-subagent-2.1.358-43x24.txt | at 43 columns the heading stands in two columns over two rows: `Bash` and `· from the general-purpose`, `command` and `agent` |
| permission-subagent-long-2.1.358-{43x24,100x40}.txt | a long type name, cut: `from the a-kind-of-agent-with-a-… agent` |
| permission-subagent-workflow-2.1.358-100x40.txt | a workflow's: `Bash command · from the "small" workflow`, with no word `agent` |
| permission-ordinary-2.1.209-100x40.txt | the lead's own command as 2.1.209 draws it, no dashed rules |
| permission-notebook-2.1.209-100x40.txt | `Edit notebook` over a box |
| permission-overwrite-2.1.358-100x40.txt | `Overwrite file`: a write to a file that is there |
| permission-run-workflow-2.1.358-100x40.txt | `Run a dynamic workflow?`, the lead's own ask to start one |
| permission-ready-plan-2.1.358-100x40.txt | a plan ready to run: `Ready to code?` under a `▔` frame, its question under a rule indented by two |
| permission-ready-plan-2.1.209-60x40.txt | the same on 2.1.209: the question, under a frame of its own, wraps at 60 columns |
| sandbox-strip-2.1.358-100x40.txt | the sandbox refused a host: `Allow example.com in the sandbox?` in a strip over the ready prompt, no dialog |

## How many requests wait, on a permission's heading (#6172)

Real captures of Claude Code 2.1.358 in a container with no network, a throwaway home and a stand-in Messages API. Format:
`tmux capture-pane -e -p`, the `first` and `second` ones with no colours. Nothing was edited; the work folder is a throwaway
one under `/tmp`. While more than one waits the heading's row ends in `1 of 2`, a cell short of the frame, also on a dialog
already open; the next one drawn says `2 of 2`. It is left out where fewer than two blanks would part it from the heading (54
columns for a subagent's, 21 for the lead's), and where the heading stands in two columns.

| File | Shows |
|---|---|
| permission-count-2.1.358-43x40.txt | the lead's own command, `1 of 2`: a background subagent's came while it was open |
| permission-subagent-count-{first,second}-2.1.358-100x40.txt | two background subagents' dialogs for one command, `1 of 2`, then `2 of 2` |
| permission-subagent-count-three-2.1.358-60x40.txt | the first of three subagents', `1 of 3` |

## One permission as its pane's width changes (#6172)

Captured as the ones above, each left open while its pane was resized. Nothing was edited. Claude Code draws the whole dialog
again at each width, back at 100 columns as at first.

| File | Shows |
|---|---|
| permission-width-2.1.358-{100x40,60x40,43x40}.txt | the lead's own command: its folder's row and its third row wrap at 60 and 43 |
| permission-one-row-2.1.358-120x30.txt | another command, of 81 cells, on one row: behind a gutter, as every command over 80 cells is. Its work folder's name was put for another of the same length |
| permission-width-edit-2.1.358-{100x40,60x40,43x40}.txt | the lead's own Edit: its second row wraps at each, and at 43 its question too, before `notes.txt?` |
| permission-subagent-width-2.1.358-{100x40,60x40,43x40}.txt | a background subagent's command: at 43 its heading stands in two columns over two rows |
| permission-subagent-edit-2.1.358-{100x40,43x40}.txt | a background subagent's Edit: at 43 `Edit file · from the general-purpose` stands whole and `agent` under its `·`. Its work folder's name was put for another of the same length |

## Claude Code 2.1.358 start screens (#6250)

Real captures of Claude Code 2.1.358 (linux-arm64, from its npm package) in a container with no network: a throwaway
`HOME`, a local stand-in of the Messages API with a made-up token. Format: `tmux capture-pane -p -e -J -S -100`; the API
key's prefix is written as `x`s, nothing else was edited. At 220 × 50, 80 × 24 and 28 × 60 but where one is named; at
28 columns Claude Code wraps the rows itself, so `-J` does not join them. None was answered.

The folder's trust has new words: `Trust this folder?`, the folder, `Files here can run code without asking.`, then
`❯ No, exit` and `Yes, I trust this folder`. "Quick safety check: …" is gone (2.1.351 still had it).

| File | Shows |
|---|---|
| `trust-2.1.358-*` | a folder it has not seen |
| `trust-home-2.1.358-80x24.txt` | the home folder: `Yes lasts for this session only.` |
| `trust-repository-2.1.358-*` | a folder inside a repository: `Trust this repository?` |
| `trust-worktree-2.1.358-*` | a worktree of a repository not trusted: `Opened from <worktree>` |
| `trust-home-repository-2.1.358-*` | the home folder is the repository: `Trust this repository and your home folder?` |
| `trust-permissions-2.1.358-80x24.txt` | trusted by a folder above, with permissions in its own settings: `An earlier Yes doesn't cover it.`, `❯ No, continue without its permissions` |
| `trust-worktree-permissions-2.1.358-80x24.txt` | the same of a worktree whose own path is trusted, its repository not |
| `add-dir-2.1.358-*` | `--add-dir` of a folder it has not seen: `Adding a new directory:`, `❯ No, start without it`, `Yes, add it` |
| `add-dir-typed-2.1.358-80x24.txt` | `/add-dir` in a session: `❯ No, leave it out` |
| `mcp-approve-one-2.1.358-*`, `mcp-approve-several-2.1.358-*`, `claudemd-external-imports-2.1.358-*`, `sign-in-2.1.358-*`, `bypass-warning-2.1.358-*`, `apikey-approve-2.1.358-*` | their words are 2.1.351's; at 28 columns each wraps and was not read |

From the binary's strings alone: `Trust every worktree listed in this folder, now or later?`, `Yes, I trust this folder
and its repository`, `Add and trust this folder?` and `Files here can run code and change settings without asking.`, none
of them reached.

`first-run-theme-2.1.358-220x50.txt`, `-80x24` and `-28x60` (#6257): the first start in a home with nothing set up,
`Choose the text style that looks best with your terminal`, which the sign-in follows. Read as the sign-in. `/theme`
draws the same rows in a session, over another footer.

## Claude Code 2.1.358 resuming a long idle conversation (#6257)

Real captures, made as the start screens above, of `claude --resume` on a made-up conversation, 30 hours idle and 250,000
tokens long: `Resume this conversation?`, `❯ 1. Resume`, `2. Start a new conversation`, and the footer `enter to confirm ·
esc to resume`. Its Esc resumes. Read as a question, its hold its own. It is drawn for a subscription alone, where the
conversation would take a share of the 5-hour limit that the vendor's settings name, after an idle hour or on another
model; the captures had a made-up login and made-up settings.

| File | Shows |
|---|---|
| `idle-resume-2.1.358-220x50`, `-80x24`, `-28x60` | the whole dialog; at 28 columns its second row is cut at `Start a ne…` |
| `idle-resume-2.1.358-80x11`, `-80x9`, `-80x5`, `-40x13` | a pane too short: the second row is off it, `↑ N more lines` stands over the footer (not at 11 rows) |
| `idle-resume-second-2.1.358-80x9` | the same after Down |
| `idle-resume-2.1.358-24x40`, `-16x50` | rows cut shorter still |
| `idle-resume-ctrl-c-2.1.358-80x24`, `-28x40` | a quarter of a second after a Ctrl-C: `ctrl+c again to resume`, for under a second |

From the strings alone, of 2.1.351 and 2.1.358: the same choice where a summary was saved, `Resume from summary (instant,
recommended)` and `Resume full session as-is`.

## A pane made narrower, not drawn anew yet (#6247)

A dialog of 2.1.358 as captured at the first width, printed into a pane of that width on tmux 3.8's alternate screen, the pane
then resized with nothing drawing it anew. A card waits until the pane is drawn anew.

| File | Shows |
|---|---|
| permission-redraw-row-2.1.358-120to43x40.txt | a command on one row |
| permission-redraw-rows-2.1.358-100to43x40.txt | a command behind its gutter; its project folder's name was put for another of the same length |
| permission-redraw-edit-2.1.358-100to43x40.txt | the Edit of `permission-width-edit-2.1.358-100x40.txt` |

## Claude Code 2.1.358 MCP elicitation (form, choice, URL)

Real captures of Claude Code 2.1.358 (linux-arm64, from its npm package) in a container with no network: a throwaway
`HOME` and `CLAUDE_CONFIG_DIR`, onboarding done and the work folder trusted, a local stand-in of the Messages API with a
made-up token, the fullscreen offer answered `Not now`. A small stdio MCP server of our own (`forms`, given with
`--mcp-config` and `--strict-mcp-config`, its tools allowed) asks with `elicitation/create`: `ask_name` a form with one
required text field, `ask_size` a form with one choice of three, `ask_link` the URL mode at an `example.invalid` address.
Format: `tmux capture-pane -p -e -J -S -100`. All fifteen read as `mcp_input`, answered on the computer
(`waitingDialogs.spec.ts`); the caret on Decline (`Accept  ❯ Decline`, the footer without `backspace to unset`) and the
URL's wait for the server were told to nobody before #6154. The phone reads the eleven forms as Accept and Decline, the
empty text field's three as not whole, and the URLs as nothing.

The dialog has no box: a rule, then `MCP server “forms” requests your input` (a URL: `… wants to open a URL`), the
server's message, the fields, `Accept    Decline`, and a footer of keys. What each key sends the server, as its log shows:

- **Accept** (↓ to its row, Enter): `{action: "accept", content: {…}}` with the values; the turn goes on. With a required
  field empty it says `This field is required` and sends nothing.
- **Decline** (→ on that row, Enter): `{action: "decline"}`; the turn goes on.
- **Esc**, also half typed: `{action: "cancel"}`. The tool returns and the turn ends as usual, not `Interrupted`. At 40
  columns, Esc on an open choice list only closes the list; a second Esc cancels.
- **The URL's Accept** opens the browser once and sends `{action: "accept"}`. A second screen follows, `MCP server
  “forms” — waiting for completion` with `Reopen URL    Skip confirmation`, and stays after the turn has ended; Skip or
  Esc closes it. Decline and Esc open nothing.

At 40 columns the header wraps (`requests your` / `input`), a field's label and value go on rows of their own, the message
is cut with `…`, and the URL is broken by Claude Code itself, so `-J` does not join it.

| File | Shows |
|---|---|
| `mcp-elicitation-form-text-2.1.358-{80x24,40x24}.txt` | the text field empty: `❯ Display name*:  Type something…`, its description under it |
| `mcp-elicitation-form-text-typed-2.1.358-80x24.txt` | the same with `Ada Example` typed |
| `mcp-elicitation-form-text-on-accept-2.1.358-80x24.txt` | ↓ to `❯ Accept`, before Enter |
| `mcp-elicitation-form-text-on-decline-2.1.358-80x24.txt` | → to `❯ Decline`, the field `not set` |
| `mcp-elicitation-form-text-required-2.1.358-80x24.txt` | Accept with the field empty: `This field is required` |
| `mcp-elicitation-form-choice-2.1.358-{80x24,40x24}.txt` | the choice closed: `Size*:  ▸ not set` |
| `mcp-elicitation-form-choice-expanded-2.1.358-{80x24,40x24}.txt` | → opens it: `▾`, `❯ ◯ Small`, `◯ Medium`, `◯ Large` |
| `mcp-elicitation-form-choice-picked-2.1.358-80x24.txt` | `Medium` picked with space, the list closed: `▸ Medium` |
| `mcp-elicitation-url-2.1.358-{80x24,40x24}.txt` | `wants to open a URL`, the message, the address, `❯ Accept    Decline` |
| `mcp-elicitation-url-waiting-2.1.358-{80x24,40x24}.txt` | after Accept: `waiting for completion`, `❯ Reopen URL    Skip confirmation` |
| `mcp-elicitation-hooks-2.1.358.jsonl` | the hooks' input for every case, `Elicitation`, `ElicitationResult` and `Notification` only; its ids are written `<…>` |

The hooks, in order: `PreToolUse` for the tool; `Elicitation` with `mcp_server_name`, `message`, `mode` and
`requested_schema` (a URL: `url` and `elicitation_id`); `Notification` `Claude Code needs your input` with
`notification_type` `elicitation_dialog` or `elicitation_url_dialog`; at the answer `ElicitationResult` with `mode`,
`action` and `content`; `Notification` `elicitation_response`; then `PostToolUse` and `Stop`. `ElicitationResult`'s
`content` holds what the person typed, so Harness must never log it.

## Claude Code 2.1.358 with an IDE connected (#6246)

Real captures in a container with no network and no account, against a stand-in model: `tmux capture-pane -p -e -J -S -100`
(tmux 3.3a), each from a fresh `claude --ide`, made-up content, typed as keys. The IDE is a stand-in for its extension: a WebSocket
server with a lock file, which tells what is open or selected. Claude Code draws that at the start of its box as a label in a colour
of its own, `38;5;74`, on every row it takes and up to its `]`; what is typed behind it has the pane's own colour. A name of 60
letters is cut in its middle to 27 with `…`, the same at all three widths, a `]` in a name is drawn `)`, and a label wider than
the row is broken inside a word. A message sent takes the label away, and the next thing the IDE tells, a cursor moved, brings it back.

| File | Shows |
|---|---|
| `ide-long-{box-empty,words,two-lines}-2.1.358-{80x24,40x24,28x24}.txt` | `made-up-quarterly-report-with-a-very-long-hyphenated-name.md` open: nothing typed, `fix the login bug`, and that with a second line `and the sign-up one`; at 40 columns the words start on the row under the label, at 28 the label itself is over two rows |
| `ide-brackets-{box-empty,words}-2.1.358-{80x24,28x24}.txt` | `[id].tsx` open, drawn `[⧉ In [id).tsx]` |
| `ide-space-{box-empty,words}-2.1.358-{80x24,28x24}.txt` | `made up notes.md` open |
| `ide-words-wrap-2.1.358-28x24.txt` | words behind a short label that go on over the next row |
| `ide-word-below-2.1.358-28x24.txt` | a first word too long for the rest of the label's row: the label stands there alone |
| `ide-slash-2.1.358-80x24.txt` | `/mod` typed behind the label, its menu over the box |
| `ide-selected-box-empty-2.1.358-{80x24,28x24}.txt` | three lines selected: `[⧉ 3 lines selected]` |
| `ide-{plan,permission}-box-empty-2.1.358-{80x24,40x24}.txt` | a plan and a Bash permission asked while the label alone stood in the box: drawn in the box's place, as over an empty one |
| `ide-{plan,permission}-draft-2.1.358-{80x24,40x24}.txt` | the same with `half a made-up sentence` typed behind the label: the box and the label stay, the plan waits undrawn, the permission is drawn over the box |

## Claude Code 2.1.358 at work between two links (#6253)

| File | Columns × rows | Shows |
|---|---|---|
| `links-working-2.1.358-80x24.txt` | 80 × 24 | a turn at work, an address in the answer over its working line and a status line of the person's under the box, each a link (OSC 8), and words in the box |

A real capture (`tmux capture-pane -e`, tmux 3.5a) in a container with no network, on a stand-in model, with no account.
Nothing in it is written over.

## Claude Code 2.1.358: a command's box at 43 columns (#6244)

Real captures in a throwaway home on macOS with a stand-in Messages API, a fresh session for each, left with Esc: no
command ran. Every command is made up and described as `Look at it`. Format: `tmux capture-pane -p -e -J`, each dialog's
lines from its frame to its footer, beside the command it asks for. The folder in the "always allow" row is written with a
made-up path of the same length, so the wraps stay.

Claude Code draws the rows behind a `│ ` gutter when the command holds a line break or is over 80 cells long (a wide letter
is two), however many rows it takes. The text wraps two cells short of the pane, four behind a gutter. A space it wraps at
goes down and leads the next row; a word that no row holds with its space is cut at the row's last cell. A wide
letter with one cell left goes to the next row.

| File | Columns × rows | Shows |
|---|---|---|
| permission-boxes-2.1.358-43x40.json | 43 × 40 | behind the gutter: two lines, a line break first and last, a blank line, a backslash, a tab, a full row, one line of 81 cells, and 94 cells as one line and as two. With no gutter: broken at a space, at a space and in a word at 80 cells, over three rows, and with wide letters, a row of them one cell short too |
| permission-wrapped-variable-2.1.357-43x45.txt, permission-wrapped-again-2.1.357-43x37.txt | 43 columns, as many rows as the capture | 2.1.357 in a phone's pane, `~/code/api-tests` and its talk made up: `psql "$DATABASE_URL" -f db/migrations/0042_split_sessions.sql`, and the same with `-d app_dev`, each over two rows with no gutter. The first from its frame down |
| permission-wrapped-variable-2.1.357-80x23.txt | 80 columns | the first of them on the computer's pane, over one row |
| permission-sweep-commands-2.1.358.json | 40 to 120 × 40 | six commands, each with its text and its dialog by width: `psql`, `path80` (80 cells) and `wide` (79 cells, wide letters) at every width from 40 to 82; `short`, `long` (132 cells) and `breaks` (three lines) at 40 (`breaks` 41), 43, 60, 80, 81, 100 and 120 |
| permission-boxes-last-cell-2.1.358.json | 40, 43, 60, 78, 80 × 40 | a row full to its last cell, then the next letters after no blank, one, two and three (at 80 none and one: more is over 80 cells), each beside its command; and one at 41 whose three blanks take a row of their own |

These two are the dialog alone, `tmux capture-pane -p -e -J` with its colours, the blanks at a row's end and the empty rows
at the end left out; the folder in the choices is a made-up path of the same length. In the sweep a rule is written as one
letter, `─` or `╌`, and stands for the pane's whole width. A newer version is captured the same way: one pane, each command
asked for afresh, or the pane resized and read once Claude Code has drawn it at the new width.

## A pane too low for its answers (`low-*-2.1.358-*`, #6258)

Real Claude Code 2.1.358 on a stand-in model, 2026-12-25: one dialog a kind, asked at 80x24, the pane then resized.
`-moved-`: Down pressed once at that size. A question draws the answers it has room for, `↓` or `↑` before the one at the
edge, and under them `+2 more options` or ` ↑ 1 more line · +4 more options `; its own `Type something else` counts. A
permission draws fewer rows and says nothing: at 80x10 its No is gone, at 80x8 all but `1. Yes`. A hidden answer's number
still picks it.

| File | Shows |
|---|---|
| `low-question-*` | one question of three answers with descriptions |
| `low-question-long-2.1.358-42x39.txt` | four answers of some 30 rows each, at a phone's size |
| `low-ticks-*` | four boxes to tick |
| `low-permission-*` | a command's permission, four rows |

## Claude Code 2.1.357 and a command it doesn't show (`permission-command-unshown-2.1.357-90x34.txt`, #6258)

Real Claude Code on a stand-in model, tmux 3.4: in place of a command, its box holds Claude Code's own words that it is not
shown in full. The talk above is left out.

## Claude Code 2.1.358 and a choice that names two commands (`permission-two-commands-2.1.358-*.txt`, #6258)

A Bash permission whose second choice ends `… commands in <folder>`, captured without its colours, the home folder's name
made up at the same length. At 80 columns its row breaks before `in`, so Claude Code's own word `commands` stands at the
pane's edge. At 42, a phone's width, the folder breaks inside its name besides.

## Claude Code 2.1.358's normal screen in a low pane (`low-history-*.txt`, #6258)

A stand-in model, tmux 3.4, `tui: default`, captured with the rows over the pane and without colours, the project's folder
made up at the same length. There Claude Code draws a row fewer than its pane has, and says how many of a dialog's rows
stand over it: `↑ 5 more lines`. A pane made lower leaves rows of the drawing before over it, not always all of them.

| File | Shows |
|---|---|
| `low-history-2.1.358-42x12.txt` | a permission that came up in a low pane: its five rows are over it |
| `low-history-2.1.358-100x39.txt` | one of a command of twelve rows, whole in its pane |
| `low-history-lowered-2.1.358-100x14.txt` | the same, its pane made lower: 14 rows are said to be over it, and seven are there |
| `low-history-edit-lowered-2.1.358-100x12.txt` | an edit, its pane made lower from 39 rows: 29 are said, 23 are there |

## Claude Code 2.1.358's own queue of messages (`message-queue-2.1.358.json`, #6398)

The `queue-operation` records of 21 real conversations, with made-up words, by how each message left the queue or stayed in it:
`waits` (two still in it as the engine ended), `nextturn`, `intoturn`, `takenback`, `backagain`, `removed`, `twins` (the same
words twice), `esc`, `sendnow`, `quickterm`, `quickkill`, `kill1s`, the engine's own notices (`notice`, `noticewaits`,
`noticelast`, `mixed`, `mixedheld`), `sixlines`, a shortened paste (`label`), one
with a picture (`picture`) and a command of the engine's own (`slash`).
