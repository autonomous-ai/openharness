# A permission card shows the command itself (#6063)

## Why

A command's permission card offers Yes on the computer's behalf. Today its line is the first text under the prompt's heading. In Claude Code 2.1.347 and later that is the model's description, or `Run shell command`, and never the command. For a Codex command of several rows it is the last row alone. The person approves a command they haven't seen.

## What holds after

1. The card shows the command whole, as the engine draws it, line breaks kept.
2. When the card can't be sure it holds the whole command, it says so first: `Not the whole command: …`. Every row that approves is answered on the computer only, and the declining row stays free. The "always allow" rows are approving rows too.
3. The same on the dial, the Desktop and the phone. On the phone a long command is whole and scrolls, with the answers in reach. On the Desktop the bell's line reads the command ("Not the whole command" first when it isn't) and leads to the pane, where the engine shows its own prompt.
4. On the dial, which holds 255 bytes (the round dial's `prompt[256]`), the command follows `Allow: `, with no "Approve Bash command: " in front. A command longer than that is sent cut, and the dial offers its approving rows as "Yes (in the app)": the dial can't show it, but the phone and the Desktop can. The daemon refuses that dial's yes to such a card, a spoken yes too; the phone's and the Desktop's yes still work.
5. Two reasons, two words: "answer on the computer" when Harness can't be sure it has the whole command; "Yes (in the app)" when only the dial is too small.
6. The model's description never stands where the command should, and is left out everywhere.
7. An approval of Claude Code or Codex keeps its yes from afar only where Harness knows the dialog: a command read
   whole, or a dialog it knows by heading (below). Any other is approved on the computer, its No still free from afar.

## Approaches

- **A. The screen only.** Read the rows between Claude Code's `╌` rules, or Codex's rows after `$ `. This works with no hook, but a pane too short to show the box can't show the whole command, and it can't tell where a long token wrapped.
- **B. The hook first, the screen to confirm. (Picked.)** Both engines' PermissionRequest hook gives `tool_input.command` whole (measured: Claude Code 2.1.357, Codex 0.180.0). The hook script already sends `/api/hook/wait` for this event; it adds the command. The card uses it only when the dialog on the screen is that command's: each command row the screen shows appears in the hook's command, in order. When the rows on the screen fit more than one open command (a teammate's and the lead's), neither is whole. With no hook (Codex with its hooks not trusted, an older engine), or when they don't match, it falls back to A.
- **C. The hook only.** It can't tell which dialog the person is looking at when two waits overlap (a teammate's and the lead's), and it gives nothing without hooks.

## The parts

- **`hook/notify.mjs`** (outside the core): for a PermissionRequest whose `tool_name` is `Bash`, it posts the command, masked as it masks a question's words, on a route of its own, `/api/hook/permission`, after the wait it already posts. It is bounded at 4 KiB, and one cut at the bound is sent with `whole: false`. No other field from `tool_input` is sent, and the description isn't sent.
- **Old and new together:** the wait route doesn't change. A daemon from before this change answers the new route 404, and its wait is taken as today. The route carries the hook's delivery id, so it lands after its own wait, as `/api/hook/question` does.
- **The core's hook route:** it keeps that command beside the session's open wait, as the watcher keeps a hook's questions (`noteHookQuestions`), in memory only, and drops it when the wait ends. Neither the command nor its length goes to a log or a count.
- **`kit/questionPane.ts`:** one function, `permissionCard({ header, command, whole, rows })`, returns the card's `{ question, rows }`.
  - The question is `<header>: <command>`, where the header is the screen's heading as today (for example `Bash command · from the worker agent`).
  - When not whole, the question is `Not the whole command: <header>: <what is seen>`, and every approving row gets `onComputer`.
  - No 160-letter cut for a permission.
  - Every letter that can't be seen (a control letter other than the line break, a right-to-left mark, a zero-width letter) is shown as an escape such as `<U+202E>`, never dropped.
  - agy's reader calls it too (#6060, Builder08), so there's no new shared field.
- **The screen side**, used when the hook gives nothing:
  - What isn't explained row by row is not whole: each row from the dialog's top to its rows must be where its engine draws it.
  - Claude Code: the frame, the heading on the next row, the words, a `╌` rule, the command, a `╌` rule, the notes, and `Do you want to proceed?` last. Exactly two rules: the command one row behind a space, or every row behind a `│ ` gutter. A dialog headed `<X> command` that doesn't read so is a command card that isn't whole. Words of many rows go behind the gutter too, so a dashed row there is never a rule (measured, 2.1.357).
  - Codex: one `Would you like to run the following command?` in the whole pane, one `$ ` row, and above it only what Codex draws: blank rows, `Environment:`, `Reason:` and its own rows. Codex draws the reason on one row (measured, 0.180.0). The command runs from `$ ` to the first numbered row.
  - Either way, a row the engine cut with `…` makes it not whole.
  - Its own rows are anchored where no word of the model's can be: Claude Code's frame and dashed rules from the pane's
    first column, Codex's title in its own column. A frame or a title drawn in the words or the command is the words.
  - Codex's `don't ask again for commands that start with` row names the command's start, its words quoted as Codex
    quotes them (`'…'` for `"…"`): one whose words the command doesn't begin with makes the card not whole.
- **Rows:** a row's label may repeat a command's own words, and its wrap can read as a row (`1. No, stop`), whose digit
  presses another. A numbered line at or right of the label it hangs under is that label; rows run 1, 2, 3, or the
  dialog isn't read. A footer's words inside a row (a folder named `enter to confirm`) are no footer. Read as Claude
  Code's or Codex's, a pane is read by its engine's own marks alone, and a dialog with numbered rows under its footer
  isn't read.
- **Known dialogs** (the rule turned round, Builder09's review, Leader01's decision): a yes from afar is free only where
  the reader knows the dialog. Any other approval of Claude Code or Codex is the computer's to approve, its No free; the
  daemon logs `approval not known · <engine>` once per question, with nothing else, so we see what people lose.

  A card that takes a yes from afar shows what the yes is for, whole (Leader01, on Builder09's and Builder12's reviews):
  each known dialog but a plan is carded by its subject, read from its own rows as a command is (Claude Code: between
  its heading and its first dashed rule, and the box between the rules; Codex: its `Destination:`). It goes through the
  same card as a command: masked, cut, letters drawn as nothing, room. One not read whole, or cut with `…` by the
  engine itself, is not whole, and only its No is free. A short pane drops Claude Code's blank rows: blank rows
  don't count. The card holds the whole name, however long; whoever shows less of it shows no yes. Between Claude Code's
  box and its question no row but its own (an MCP tool's `About the …` and its description); a row it doesn't draw
  there, or one of its warnings anywhere in the dialog (`… cannot be reviewed, so approval is one-time only (deny unless
  expected)`, `… cannot be shown in full`, `… too large to preview`, `… not previewed`), is the computer's. `Enter plan
  mode?` stays left out until it has its capture.

  A path the engine wraps is read over its rows (Leader01, with Builder09): the file of an edit, a write or a read,
  the folder in an "allow reading from" or "always allow access to" row, Codex's destination. The person at the
  terminal reads the same rows, so the card tells no less than the dialog. A row full to the dialog's own width
  (Claude Code: a cell short of its frame; Codex: two short of its rows, whose trailing spaces the capture keeps) joins
  the next with nothing; a shorter one was broken at a space and joins it with that one space. A letter not one cell
  wide, a width not known, another indent, a row that neither fills nor was broken at a space: not whole. Where the
  question names the file, it is the path's last part. The engine drops a space it breaks at, so a space falling right
  at the edge reads as nothing; no `/` or `..` can hide there. Never a command's words, an MCP argument, a search or an
  address: those are read from one row.

  Under a command's box Claude Code speaks, never the model (Leader01): why it asks (`This command requires approval`,
  or one of its 30 `… can't be checked before it runs` reasons, as `A variable in this command can't be checked before
  it runs` on every asking command with a quoted `$X`) and the clock of a request it will block for a session no one
  attends (`⚠ Claude Code will automatically block this request in m:ss, to avoid holding up an unattended session`)
  keep the yes: each known by its whole words, wrapped or behind its gutter, and naming nothing the card doesn't show,
  the command being whole on it. A warning (`Dangerous rm operation …`), a reason it doesn't have, or any row the reader
  doesn't know gives the yes on the computer only, its No free. Rows inside the box, its description among them, are read as before. Bash and
  PowerShell alike.

  | Engine | Dialog | Its subject | Card |
  |---|---|---|---|
  | Claude Code 2.1.357 | Command (`Bash command`, `PowerShell command`, a teammate's) | its command | `Approve Bash command: <command>` |
  | | Edit file, Create file, Overwrite file | the one row under the heading, the file its question names | `Approve Edit file: <file>` |
  | | Edit notebook | the same, then its change (`… cell …`) | `Approve Edit notebook: <file>` |
  | | Read file (outside the folder) | its call alone in the box | `Approve Read file: Read(<path>)` |
  | | Fetch | its address, on its `url:` row or the one under it, with its query; its host written as it is reached (no name before it, no other script, no number) and the one the dialog and a "don't ask again" row name | `Approve Fetch: <address>` |
  | | Tool use | the one row naming one `<server> — <tool> (MCP)` | `Approve Tool use: <server> — <tool> (MCP)` |
  | | A web search | its words | `Approve web search: <words>` |
  | | Plan: `Exit plan mode?`, `Ready to code?` | none: its frame and title | its question |
  | Codex 0.178.0 / 0.180.0 | Command | its command | `Approve Shell command: <command>` |
  | | Edits | its destination, wrapped as a path; its description and destination the only rows | `Approve edits: <destination>` |
  | | Plan (`Implement this plan?`) | none: its title and its rows | its title |
  | | An MCP server's tool | its title, right under the one `Field n/m` row, naming server and tool | its title |

  Codex: a dialog is read only with one of Codex's approval titles (by their own first words) in the whole pane, and
  its own rows; a title the conversation or a command draws makes it not whole, and no dialog's end above sets one aside
  (a footer's words may be a command's). A title it wraps is its title still (an MCP tool's long name wraps before
  `MCP server to`). A model's own `Do you want to …?` is no title. Each dialog's rows to the letter; its Cancel is free as a No is.
  A row with words hanging under it that aren't its label's next words, in order, is a row cut short; under a row
  that declines or asks for words (a plan's `Tell Claude what to change` and its hint) they give no yes. A dialog
  whose yes is not its first row (Codex's hooks review) is an approval too.

  Real captures at 80×24 and 60×20 with short and long names, and paths of 60 to 160 letters at 80 and 100 columns:
  they keep their yes (fixtures `*-60x20`, `*-80x24`, `*-long-*`, `*-path*`); a name the engine cuts itself (Claude
  Code past 160 letters, an MCP tool's) is not whole.

  Left out, so approved on the computer: Claude Code's network request outside the sandbox and any other heading or
  older layout (before 2.1.347, no dashed rules); a tool use naming no server and tool; Codex's network access, its
  input sent to a terminal (a command too, not shown whole), its permissions request, and its credit-limit question.
  Their No, or Cancel, stays free. The model's own questions (Claude
  Code's with a row to type in, Codex's with Enter to submit) are no approvals.
- **What a mask hides is not seen:** a card whose command or rows lost anything to masking, a row at a time or as one
  text (as the dial masks it), is not whole. So is a command with room that pushes the rest out of sight on a small card
  (24 spaces in a row, an indent too, or three empty rows), or a letter drawn as nothing (a filler, a blank braille cell,
  a variation selector).
- **An answer counts only for its own dialog** (Builder08): with no request id, an approval takes an answer only
  under its own text to the letter; with one, every approval's id rests on a salted mark of its rows as drawn, from its
  own top, so two that read alike, masked or not, never share one. A lower pane drops Claude Code's blank rows outside
  its dashed box: those aren't in the mark, so a resize keeps an open dialog's id.
- **Masking:** the command goes through the same secret masking as a question's text.
  - From the hook, it is masked on the whole string, so a key can't break over rows.
  - From the screen, rows are masked as `maskPaneView` masks a wrapped label: a key broken at the edge shows no part (#6056's tests).
  - `maskPaneView`'s test for a cut title (`TITLE_CUT`) becomes the card's own `whole`.
- **The dial:** 255 bytes, `Allow: ` and the command. One that doesn't fit is sent cut, ending `…`, its approving rows labelled "Yes (in the app)". The daemon refuses that dial's approving answer to that card, typed or spoken, and takes the same answer from the phone or the Desktop. (Where the dial's frame is built and its answer arrives: in the plan.)
- **The dial's share:** counted on recorded commands, how many don't fit 255 bytes. The PO has the number: 23% fit with the first plan, 45% with these points.

## Short places

The card's question and key stay whole in the core: the Desktop and the phone, older ones too, show that line as the
card. Whoever shows less than the whole command offers no yes, only No. Each place that keeps a short text cuts for itself:

- **The dial** (`cable/dialCommand.ts`): every field is 255 bytes at most (the firmware's key, prompt and options
  `[256]`; one longer turns the question off, its No too). Its card's key, words and rows are cut on a whole letter,
  ending `…`, and a row's `(in the app)` or `(answer on the computer)` is kept. An approving row cut to fit is the
  app's too, and on a card with a row that is the app's the dial answers No alone: a `Yes` in no row's words, which its
  firmware never sends, is refused. The dial's answer, by key or reviewed,
  goes back in the core's key, words and rows, which a reviewed answer is checked against. A yes that is the app's goes
  back as the dial read it: the core takes it for no row of its own. Its ring is in the core's words, as the Desktop's
  drawer row is, so a question read on the dial stays read.
- **Another machine's question** carries its `permission`, and this computer's dials make the same card from it. An
  older machine sends none, and its question goes as before.
- **The phone's notification** reads a question from its start, so `Not the whole command` and `Approve` show, folded to
  one line and cut at 180 with `…`. (It read a text's last paragraph, which a command with a blank line made its tail.)
- The Desktop's bell line is cut at 2000 letters; the phone's sheet and the Wi-Fi device link take it whole.

## Red first (from the captures)

1. **The dangerous tail.** A Claude Code pane too short to show the box shows a harmless start of the command, and the hook's command ends `; rm -rf "$HOME"`. The card shows the whole command. With the hook missing, the card says `Not the whole command` and offers no approving row away from the computer.
2. Each layout captured (Claude Code: ordinary, described, long, six rows, teammate; Codex: one row, six rows; 100×30 and 80×24) gives the command whole on the card, and Codex's six rows are marked as a permission.
3. A hook whose command differs from the screen's (two waits overlapping) falls back to the screen.
4. Edits and plans read as before (the existing captures).

After the fix, a real run in a throwaway home: Claude Code and Codex, the card read through the daemon's own frames.

## Design (data)

- **Stored:** one command per open permission wait, in the daemon's memory only, 4 KiB at most, dropped with the wait. Nothing on disk.
- **Synced:** to the person's own devices, as the card's text is today, masked. Nothing new goes to the backend beyond what a card's text already carries.
- **Exposed:** to the person's clients that are allowed to see the card, as today.
- **Logs and counts:** never the command, nor its length. A count of permission cards by source (`hook` or `screen`), by whole or not, and by too long for the dial.
- **Limits:** 4 KiB for the hook's command; the card's own text bound stays where the transport already sets it.

## Platforms

The daemon and hook script on macOS, Linux and Windows. The cards on the Desktop and the phone, and on the dial.

## Known limits until the hook's command

The screen alone can't tell these apart; the hook's command (part 2) can. None is worse than before this change.

- A letter tmux drops from a capture (`ls` + a filler + `x` can read `lsx`).
- A row the pane wrapped and a real line break look the same.
- Right-to-left letters show in another order.
- Codex under 46 columns wraps its title: no command is read, and its yes is the computer's. Under 45 columns
  headings and a plan's choices are cut.
- A path's space right at the edge where the engine wraps reads as nothing.
- Two Codex plans that differ only ten or more rows over their title share an id (as on main).
- A Fetch address with a line break, then ` prompt: …`, shows its first part; its host is right.
- The conversation starting a row with one of Codex's titles takes the yes away (the safe side).

## Left to the builder

The exact pane heights for the cut captures, and the wording of the count's name (Naming System).
