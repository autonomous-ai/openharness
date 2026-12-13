# Claude Code screen readers on a pane too short for the dialog (#4872)

## Intent

A message must never be typed into a Claude Code dialog. Today, on Claude Code 2.1.327–2.1.337 in its fullscreen
renderer (the default for new installs since 2.1.239), an AskUserQuestion dialog taller than the pane loses its top
(the question and the `❯` row). The daemon then reads the pane as a ready prompt box. A person's message or a command is
pasted into the dialog's free-text row, and the person's next Enter sends it as the question's answer. Deliveries, the
Device and Agent Messages are held only by chance. This is live on people's machines (verified against real Claude Code
binaries, below). Claude Code 2.1.339 no longer produces that shape, but misreads its own question dialogs in two other
ways.

## Evidence

Real Claude Code binaries (2.1.225, 2.1.327, 2.1.334–2.1.339) ran in a private tmux with an isolated HOME and a fake
Messages API that returns a scripted AskUserQuestion. No account was used. The daemon's own capture
(`capture-pane -p -e -J -S -100`) was read by `screen.inspect`: 235 captures, panes 8–24 rows high and 60/80/100
columns wide.

- **Fullscreen renderer:** it draws on the alternate screen, so tmux keeps no history. The capture holds only the
  visible rows.
- **Classic renderer:** it keeps the dialog's top in the 100 rows of history, and reads right.
- **2.1.337 fullscreen, misread as ready:** 2 options at 14×60, 3 at 16×60 and 16×80, 4 at 20×80. 2.1.327 also misreads
  at 20×60 and 24×60. At the 12-row floor, only an option description of about 450 characters triggers it.
- **2.1.339:**
  - a multi-select question reads `permission_open`, because its footer (`↑/↓ to navigate · Space to toggle · Esc to
    cancel`) has no "Enter to select";
  - a dialog taller than the pane reads `prompt_hidden`: the message is held, but the question never reaches the dial
    or the app.
- **Also found on short panes:**
  - a plan-approval dialog gives `paneModal` null (`kit/pane.ts:318`), though `messageHold` still holds;
  - the Rewind menu reads `pane.idle` true (`kit/pane.ts:276-292`), though messages are still held.

## Cause

`cli/src/engines/claude/composer.ts:29-36`, the fallback for a draft taller than the pane. When neither the `❯` row nor
the box's top rule is on screen, every indented row above the first rule is taken as draft. A dialog's options are
indented too, and its inner rule is taken as the box's bottom. The result is `ready`, and `questionPane`
(`claude/screen.ts:14`) then drops the dialog because the composer is not `absent`.

## Goals

1. **(Priority 1)** A Claude Code question dialog cut at its top, at any pane height, never reads as a ready or popup
   composer. Messages, commands, deliveries, the Device and Agent Messages are all held.
2. **(Priority 2)** Claude Code 2.1.339's dialogs read as questions:
   - a multi-select question reads `question_open`, not `permission_open`;
   - a dialog taller than the pane is recognised as an open question, not `prompt_hidden`.
3. **(Priority 3)** On short panes, a plan-approval dialog gives `paneModal` `permission`, and the Rewind menu does not
   read idle.

## Non-goals

- Desktop's terminal floor stays at 12 rows (owner, 2026-12-08). The floor is not lowered here.
- No change to how a dialog is answered, to what the dial or the app draw, or to any other engine's reader. Codex reads
  right at every height measured.
- No change to the daemon core's input path; the fix is in the Claude Code and kit readers.

## Anti-goals

- A reader that types into a pane it is not sure is the prompt box. When unsure, hold.
- A pane that does show Claude's prompt box held for good. A draft taller than the pane, and the 2.1.339 capped box
  (`↑ N more`), must still read `ready` (regression tests from #4815 and #4843 stay green).

## Approach (approved by the PM: C)

Three approaches were considered:

- **A. Recognise the dialog from its bottom rows.** The question or permission footer, "Chat about this", "Type
  something" or the 2.1.339 multi-select footer is enough. This shows the question, but it is positive recognition, so
  a footer that changes in a later version slips through.
- **B. Fail closed.** The fallback reads a draft taller than the pane only with positive evidence of Claude's own
  prompt-box footer under the bottom rule (the mode row `⏵⏵ …`, `? for shortcuts`, the context percentage, the
  shortcuts hint). Without that evidence the pane reads `prompt_hidden`, so the message is held. This is safe, but the
  question is still not shown.
- **C. Both (chosen).** B is the safety for Priority 1. A makes the question visible for Priority 2.

The design:

- **Composer fallback (B), in `claude/composer.ts`.** The "draft taller than the pane" branch (no `❯` row, no top rule)
  returns `ready` or `popup` only when the rows under the bottom rule match Claude Code's prompt-box footer. Otherwise
  it returns `absent`, and the screen reads `prompt_hidden` unless a dialog is found. The capped branch (`↑ N more`) is
  unchanged.
- **Question from the bottom (A), in `kit/questionPane.ts` and `lib/dialogEnd.ts`.**
  - `QUESTION_FOOTER_RE` takes 2.1.339's multi-select footer, which has no "Enter".
  - `questionPane` no longer drops a dialog because of the composer fallback. Its order is fixed so a found question
    dialog wins over a composer guess.
  - A dialog anchored on its footer, with its question and first rows cut, is read as a question:
    - with its title visible, it is announced, with the options it shows;
    - with its title gone, it is the existing `partial: true` view, which holds messages as `question_open`, keeps the
      dialog open, and is not announced.

  `partial` already means "open, not enough to announce" (Codex, `facets/screen.ts:33-38`). Announcing a question whose
  text is cut would need the dial and the app to draw a question with no text, so it is left out. **Decision for the
  PM:** it differs from "shown with a 'partial' flag".
- **Plan approval and Rewind, in `kit/pane.ts`:**
  - `paneModal` reads the plan-approval dialog as `permission` when its first row is the visible top;
  - `latestPromptLine` and the placeholder check do not take the Rewind list's italic `❯ (current)` row as an empty
    prompt.

## Tests (red first)

- **Fixtures:** a small set from the real captures, all made with the fake API and holding no personal content.
  - Claude Code 2.1.327 fullscreen, 2.1.337 and 2.1.339, at 12, 14, 16 and 20 rows, each cut and whole: 2-, 3- and
    4-option questions, multi-select and tabs.
  - They go under `cli/src/engines/claude/__fixtures__/` with a README naming the version, the size and the fake-API
    source. The 2.1.225 fixtures stay.
- **Readings** for each fixture: `composerState`, `messageHold`, `teamHold`, `paneModal`, the question found, and
  `partial`. A cut dialog must hold every route, and core input's delivery and command holds must agree.
- **Regression:** the 8-row red tests (71f631105f, `cli/src/testing/shortPane.ts` and the `shortPane` specs) are carried
  onto this branch. The capped-draft and taller-than-pane draft tests from #4815, #4843 and #4850 stay green.
- **Captures, not crops:** the short-pane cases are real captures from fake-API runs at 8–24 rows. Shorter crops come
  from those captures. The PR says so.

## Calls made after the builder check (the PM may reverse any)

- **Prompt-box evidence:** blank rows, a `/` command popup, or `@` suggestions under the bottom rule count as the
  prompt box, as today. This keeps `lib/composerScreen.spec.ts` ("ready with a draft taller than the pane", and the
  `/model` popup) green.
  - A dialog's own rows under that rule ("Chat about this", a question or permission footer, numbered options) never
    count, so the pane reads `absent`.
  - Any other text under the rule (a custom `statusLine`) does not count either. The pane reads `prompt_hidden` and
    the message is held: fail closed, accepted for the rare draft taller than the pane.
  - The builder runs the reader over all 587 real captures and shows that no cut dialog leaves only blank rows under
    its inner rule.
- **"Title":** the question's own line (or the dialog's first row) is on screen. Any dialog without it is `partial`.
  The nearest text above the rows is never taken as the question.
- **Shared code** (`QUESTION_FOOTER_RE`, `locateQuestionPane`, `earlierDialogEnd`): changed once, for every engine.
  Another engine's reading may only change towards holding (never from held to typed), and every other engine's tests
  stay green.
- **Duplicated fallback:** `kit/pane.ts` `claudeTallDraftBottom` repeats the composer fallback and gets the same rule
  (one helper, not two).
- **2.1.339's free-text row:** it is named "Type something else". The reader misses it, so the dial offers it as an
  option, at any height. It is fixed in the 2.1.339 task, because it is the same reader and the same version's format.
- **Fixtures:** one cut and one whole capture per version and shape (about 33), not every height. The whole-capture
  check covers the real captures (587 screens; the folder's other files are `.meta`).
  - a 2.1.339 multi-select with neutral wording (not matching `PERMISSION_UI`);
  - the shapes the matrix lacks (2.1.337 multi-select and tabs; 2.1.327 fullscreen with 2 and 3 options), captured
    with the same fake-API scripts and the binaries on disk.

## Left to the builder

- The exact prompt-box footer evidence, kept as one named pattern next to `CLAUDE_RULE`, with a comment naming the
  versions it was read from.
- How the bottom-anchored question view reuses `locateQuestionPane` (no second parser).
- Run the CLI local gates `scripts/local-checks.py` names for these paths.
