# What asks for the person always rings

## Intent

When the dial's Sound is on, three things always ring, with no presence, on-screen or Needs-you exception:

1. every `harness device notify` card, a second card from the same agent while its first still waits included;
2. a permission ask (Claude Code, Codex, every engine that has one) and a question with options (AskUserQuestion, a
   pane's picker);
3. a failed turn of the agent itself.

Today a card from an agent the person is with is held quiet: shown as a drawer row with no sound, and asked once at its
turn's end if the person has gone by then (`rouse`). Tested on a dial, the card showed and made no sound, so the person
missed the ask. Other rules hold back the other two cases in the same way (a failed turn on screen is silent, as the
on-screen check runs before the failed one). Decision by Ken (2026-12-07): each of these rings when it comes. Sound off
on the dial still mutes it; that stays the firmware's job.

## Change

1. `Notices.notify` (`cli/src/cable/notices.ts`) no longer reads presence: a card shown rings, and so does a second card
   of an agent whose first card still waits. A dial holds one question an agent and rings only for a question id it was
   not told before, so the newest card takes the agent's face and is asked under its own id; the older one's question
   closes on the dial, and it comes back held, with no ring, when the newer goes. That holds for a plain or proceeding
   card after a waiting one too. A dial that says `needs` shows each card as a row of its own with its own ring.
2. Removed, as only presence-held cards used them: `Pending.quiet`, `present` and `needQuiet`; `rouse`, `rouseNeeds`,
   `Notices.quiet()`, `RousedCard`, `NeedCard.quiet` (`cable/needs.ts`); the `present` dep of `Notices`. In
   `cli/src/services/devices.ts`: `rousing`, `rouseNotice` and the `notices.quiet` branch at a turn's done; the
   `· present` suffix of the notice tally; the `present` argument of the notice count. In `cli/src/cable/dialUsage.ts`:
   `noticeRoused` and the counts `dial_notice_present` and `dial_notice_present_roused`, which stop arriving from this
   CLI on. The backend keeps accepting both names (older CLIs still send them) and is left unchanged.
3. Every rule that makes a permission ask, a question with options or the agent's own failed turn silent, quiet or a
   lower tier because the person is present, the agent is on screen or Needs you is set goes. The plan lists each rule
   found and what becomes of it.
4. Kept: one ring per item, with no ring again on a reconnect, a redraw or a restore; a subagent's own failed turn stays
   silent; ordinary finished turns keep their tiers (Needs you, present, onScreen, `rule:present`); Clarify's
   `not needed`; presence for the Stop hook's nudge (`present`, `presentAtStop`); restored, silent and asked cards; the
   limits.
5. Docs and checks that describe or read the quiet card change with it: `cli/AGENTS.md`'s devices row, the e2e and
   eval checks that read `· present`.

## Decided cases (2026-12-07)

- Clarify's turn: its ask stays silent, as it is the item the person was just told to answer and one item rings once;
  a failed turn during Clarify rings as an alert, not a `list` row, as a failed turn always rings.
- `heldOnTab` stays: it decides which agent the dial shows, not presence, and the dial stays on the Harness tab (Ken,
  2026-11-26). Known case: an outside agent's ask does not reach a dial held on the Harness tab.
- Firmware, outside this change: the published round dial 0.0.94 (`c8a0ae79df`, 2026-10-28) does not ring a question
  or a `turn.error` for the agent on its face; `3fbc722727` (#4654, 2026-11-27) made every alert ring and is not
  published yet. Its release is taken up apart.
- The person's words from the dial count as a typed prompt (Ken, 2026-12-07): when they reach an agent, its plain or
  proceeding card goes (end `said`) and its waiting cards stay, marked prompted, until the agent closes them with
  `--done <id>`. This undoes the close of every card of that agent of 2026-11-30 (Diego); a Voice on one card still
  takes that card alone.
- Unplugging the last dial ends no card (Ken, 2026-12-07): the `detached` end is gone. A dial plugged in again holds
  each pending card, one that rang never asked again. The core tells a Harness agent's turn start only while a dial
  listens, and stays so: a plain card a prompt during the unplug would have closed is held again with no ring, until the
  next prompt, a newer card or 24 hours. Waiting cards are unaffected: only `--done` or Clarify closes them.
- An agent's leaving keeps its waiting cards (Ken, 2026-12-07): an exit or a crash answers none of its asks. Its plain
  or proceeding card goes (`gone`); its waiting cards leave the dial (their question closes; no row, face, Reply or tap)
  and stay pending, `unfound` as a restored card is, found again by id, else session, else pane for an agent that names
  no session, never by another session in the same pane. The same session back (resumed, or reopened in Harness under
  its id) shows them held, with no ring; one never found expires at 24 hours. Its wait and outcome count at that end.
  No core change.
- A `/clear` in Claude Code is no exit (2026-12-07): it ends the old conversation's cards, waiting ones too, as
  `cleared`, the end a new conversation in a Harness pane gives them. Outside a pane it is told by another session's
  start in the same process (`/clear` or `/resume`), whether the old one's end came first or was lost; Claude Code's
  SessionEnd reason does not reach the devices without a core change. Not for Codex, whose one server runs every TUI's
  sessions. An exit or a crash keeps the waiting cards, as above.
- Harness Pro, outside this change: `looking` (`devices/harness-pro/firmware/main/app/pod_glue.c:1049`, used at 1067)
  silences a `turn.error` and a question without `needs` while the awake glass shows that agent. It is its own task.

## Test (red first)

Each case while the person is with its agent and the agent is on screen:

- a waiting notice rings: shown and rung, not quiet, and the dial is asked the question, not held as a row; through the
  devices service too;
- a second waiting card from the same agent rings;
- a permission ask and a question with options ring;
- the agent's own failed turn rings, during Clarify's turn too; a subagent's failed turn stays silent.

## Not in scope

The tiers of an ordinary finished turn and the Stop hook nudge's presence rule. The backend's count names. The
firmware.
