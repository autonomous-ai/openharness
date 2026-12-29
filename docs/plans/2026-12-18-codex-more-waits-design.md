# Thirteen more Codex wait-like screens (#5653): design

## Intent

#5623 (#5649) made every Codex 0.178.0 screen that waits on the person ring Needs you, or named it not a wait. Its
final report left thirteen sources first seen in 0.174.0 that look like waits. This item reads each one: it rings,
or the gate's ledger names it not a wait with the reason. The goal: the dial rings whenever the agent waits on the
person.

## Goals

- Each of the thirteen sources either rings through a reading Harness already has (a dialog kind, a permission or a
  question), or has a not-a-wait ledger entry with its reason.
- On safety and permission screens, the dial answers only a one-session allow or a decline (#5640, #5648). Anything
  else is answered on the computer.
- **A false ring found while mapping is fixed:** the Luna Reserve upsell today reads as a question whose rows open
  purchase pages in the browser.

## Non-goals

- The launch gap (#5479 Q2) stays: no source here waits before the conversation binds.
- Nothing under `cli/src/core/` changes, and nothing there names a kind. The core loads the lists the kind joins.
- No account, backend selection or cloud flow is exercised.

## Anti-goals

- A dial row that changes a lasting setting, spends money, or moves the agent to a thread Harness does not follow.
- A ring for a screen the person opened or that goes on without them.

## Constraints

- The Mac Studio only. Real Codex 0.178.0 in a throwaway home with fakes, or from source and marked as such. Never a
  real account, credentials, a production backend or the person's apps.
- #5623's reader rules hold:
  - a screen needs two of its own lines below the last composer row, one among the last four;
  - row pairs are adjacent where rows are generic;
  - an approval's or question's footer is not a dialog.
- The gate (`cli/src/engines/waitingScreens/codex.ts`) checks ten of the thirteen files by id. The other three draw
  nothing on their own (`app/safety_recourse.rs`, `app/misalignment_policy.rs`, `permission_discovery.rs`): they are
  named in the reasons and the README.

## Approaches

- **A (chosen): one new kind for the two safety stops; the rest reuse what exists.** Safety recourse and misalignment
  both stop the chat on a safety policy. No row is a one-session allow or a decline: a rewrite forks the thread,
  Daybreak is a lasting setting, and an override acknowledges a safety finding. No existing line reads true, so they
  share one kind answered on the computer.
- **B: two new kinds,** one per safety screen. More lines for the same thing to the person: rejected.
- **C: call the safety stops not a wait.** The chat is blocked until the person acts, so this is false: rejected.

## Design

| Source (`codex-rs/tui/src/`) | Wait? | Reading | Fixture |
|---|---|---|---|
| `chatwidget/plan_implementation.rs`: `Implement this plan?` after a Plan-mode turn | yes, after a turn | permission, all three rows on the dial: implement (a one-session allow), clear context and implement (a fresh thread Harness follows through `SessionStart` `clear`, the same as Claude's plan approval), stay in Plan mode (a decline). Already read today; this item pins it | capture: `/plan`, then a stub text step with a `<proposed_plan>` block |
| `chatwidget/luna_reserve_model.rs` | no | the `/model` picker on Luna Reserve, which the person opens | none |
| `app/` and `chatwidget/safety_recourse.rs`: `You can choose a rewrite to start a new chat…` after a turn fails on a safety policy | yes | new kind `safety`, line `Review the safety stop?`, answered on the computer | capture if the stub can stream raw server events; else from source |
| `app/` and `chatwidget/misalignment_policy.rs`: `Chat stopped as a precaution` / `Chat paused as a precaution` | yes, the chat stays blocked | `safety` | same as above |
| `permission_discovery.rs` and `chatwidget/permission_discovery.rs`: `Update Model Permissions` | no | the person's own `/permissions` menu on a remote workspace | none |
| `bottom_pane/actionable_banner.rs`, inline over a live composer | no | the composer stays live | none |
| `bottom_pane/actionable_banner.rs`, the workspace-owner nudge | yes | permission, already read (#5623) | from source (exists) |
| `bottom_pane/actionable_banner.rs`, the Luna Reserve / usage-limit upsell | no, not on its own | The stop it comes with is the usage-limit quota stop, which is already read. On Luna Reserve the work goes on. Its rows buy credits or upgrade. Its question reading is removed so the dial never offers a purchase | from source |
| `onboarding/welcome.rs` | no | the header over sign-in, which is read as `sign_in`; it never waits on its own | in the `sign-in-0.178.0-*` captures |
| `onboarding/gateway.rs` | no | sign-in's sub-steps, which the person enters from sign-in | none |
| `startup_draft.rs` | no | the composer Codex draws while it starts | in every 0.178.0 launch capture |
| `app/backend_selection.rs` | no | a new chat on another backend, which the person starts; Harness runs one local backend | none |

### The `safety` kind

- **Line:** `Review the safety stop?`.
- **Hold:** `${name} stopped on a safety check. Answer it in its terminal, then send the message again.`
- **In every list,** as #5623 added `daemon`, `sandbox` and `verify`:
  - facets, kit, worker, `messageHolds.ts` and `dialogLines.ts`;
  - the usage contract and its byte-identical backend copy;
  - the Desktop's and the phone's tests that read the table;
  - `docs/cli.md` and `docs/product-measurement.md` (18 kinds).
- **Measure:** `dial_needs_dialog_safety`, the kind alone.

### Reading the safety stops

- **Safety recourse:** its title wraps under about 76 columns, so it is matched by its start
  (`You can choose a rewrite to start a new chat`). The rows are the server's own labels, and when feedback is off
  the last four lines hold only labels and the footer. So it reads as its title over numbered rows over its footer,
  the last lines under the composer.
- **Misalignment:** read by its title (`Chat stopped as a precaution` or `Chat paused as a precaution`) with its body
  line or its fixed rows (`New chat`, `Agent command center`, `Resume another chat`, `Review findings`). It has no
  footer.
- **What doesn't ring:** a reply or draft quoting these lines, scrollback above a live composer, and an approval's
  command. Each gets a test.
- **The composer placeholder:** the disabled `Chat stopped as a precaution` placeholder Codex leaves in the composer
  is checked against `composerState`.

### The Luna Reserve upsell

- **Today:** its footer (`Press enter to confirm or esc to continue working`) makes the shared question parser offer
  `Add credits`, `Upgrade` and `Continue with Luna Reserve` to the dial.
- **Change:** the Codex reader reads it as no question and no dialog. A test fails first on today's reading.

### The stub

- A step that streams raw server events (`response.metadata`, `response.failed` with an error code), with its own
  test.
- It lets a real 0.178.0 draw the safety recourse and both misalignment forms. If 0.178.0 does not draw them from the
  stub, they come from source, laid out on a 0.178.0 frame as #5623 did.
- The `Enable Daybreak` row needs an eligible account, so that form is from source.

## The gate

- **New entries:** each of the ten checked ids gets an entry with `since: '0.174.0'`:
  - a `read` with its capture or from-source fixture: plan prompt, safety recourse, misalignment;
  - `notAWait` with its reason: the rest.
- **The banner:** `bottom_pane/actionable_banner.rs` joins the workspace-owner nudge's sources.
- **The upsell** gets its own not-a-wait entry.
- **NEWEST_VERIFIED_CODEX** stays at 0.178.0.

## Measures

- `dial_needs_dialog_safety` is counted when a dial row rings, with the kind alone and no content.

## Evidence

- A red test, then green, for each reading and for the upsell.
- **Fixture redaction:** the redaction spec passes.
- **Captures:** listed in the fixtures README, with their provenance.
- **Local gates:** `test:core`; the backend's and Desktop's kind tests.
- **e2e:** CI's `linux-e2e`. The dial can't connect on the Mac Studio as a builder.
- **Codex hook trust:** not rerun, since there is no Codex raise.

## Platforms

- **CLI:** readers on macOS, Linux and Windows, which read the same pane text.
- **Captures:** from macOS.
- **Desktop and phone:** no change: each shows the line the daemon sends.
- **Backend:** names only.

## On the person's other computers (AGENTS.md 14)

- **Where the reading runs:** the agent's own computer reads its pane. The `safety` line shows on the dials plugged
  into that computer and in the Desktop on each computer, with the same words. A dialog does not reach a dial on another
  computer yet: #5683 will send it.
- **Answered on the computer:** means in the agent's terminal, which the person can open from any of their computers
  in Harness. The dial can't answer it from any computer, for the reasons above.
- **What can't:** a computer that is off can't tell its stop.
- **The phone:** keeps no map of dialog lines, nor does the Desktop: the daemon sends each dialog's line with it
  (#5694), and both show it.

## Left to the builder

- Exact regexes and the order inside `takeover()`.
- Fixture sizes, which follow #5623 (100x30, 80x24, 60x20).
- Whether the stub's raw-event step can drive each safety form on 0.178.0.
