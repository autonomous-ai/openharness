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
7. Edits, plans and other tools' prompts read as today.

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
  ending `…`, and a row's `(in the app)` or `(answer on the computer)` is kept. The dial's answer, by key or reviewed,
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

## Left to the builder

The exact pane heights for the cut captures, and the wording of the count's name (Naming System).
