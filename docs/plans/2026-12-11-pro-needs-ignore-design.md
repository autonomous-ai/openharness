# The Pro's ✕ clears a Needs-you row everywhere

Issue #5179. Builder06, tab Leader. The user's pick (Diego, 2026-12-11, B): the card's existing top-right ✕ means "I
know". The row goes from every dial at once, and nothing reaches the agent. The ✕'s "set aside, keep in Notices" goes.
Nothing is added to the card's layout.

## Why

A Needs-you card the person has read and does not want to answer stays on every dial and keeps counting in "Needs you ·
N". Today ✕ only puts it aside on that one Pro. The person wants one tap that says "I know" and clears it, without
sending the agent anything.

## Goals

- **✕ on the card page clears the row on screen, on every dial at once.** The Pro shows the next row, with k/N one
  less, or what was under the card when it was the last.
- **A card** (`kind: "card"`, from `harness device notify`) ends as a `--done` ends it: it leaves the store and every
  dial, and the agent's `--list` no longer has it. A new close reason, `ignored`, is logged and counted.
- **A wait** (an outside agent's live permission prompt) **or a pane question** (a live question in a Harness pane) is
  hidden from every dial until its prompt closes by itself. The prompt stays live in its app or pane, and nothing is
  answered.
- **Nothing reaches the agent:** no input, no keys, no turn, no message. A test shows it.
- **Once only:** a second press, or one from another dial, does nothing more and counts nothing more.
- **A measure:** a count of ignores by row kind, with no id or content.

## Non-goals

- The side button and the swipe up from the bottom edge stay as they are: they close the screen and keep the row (the
  leader, 2026-12-11).
- No ignore from the round dial, the Max, the Desktop or the CLI in this item.
- A wait's or pane question's live question stays where it is shown: it is the prompt itself (the leader,
  2026-12-11). A round dial keeps a wait's or a pane question's live `question` frame; a Pro or a Max shows a wait
  only as its row; a pane question's frame stays where it is shown.
- No change to how a wait or a pane question is answered, or to the core.
- No "undo".

## Anti-goals

It fails, even if it works, when:
- an ignore reaches the agent, answers a prompt or moves the agent's focus;
- a hidden wait or pane question stays hidden once its prompt is over and a new one comes;
- the hidden marks grow without bound;
- an id, an agent name or a line reaches a log or a measure;
- the core gains a line for it.

## Constraints

- **Devices process only on the host.** Notices and Needs live there (`cli/src/cable/notices.ts`, `needs.ts`); the
  core knows nothing of notices.
- **The Pro reads at most 16 `welcome.features` names** (`cable_features.c`: more and it reads none), and is sent 13
  today. One more fits.
- **One way:** the ✕'s set-aside path goes in the same PR, with its tests; the design doc
  (`docs/plans/2026-12-03-pro-notice-design.md`, row 12 and the ✕ lines) and the gallery (the golden screens) change
  with it.

## Approaches

- **A, chosen: a new message `needs.ignore {id}`, Pro → daemon,** offered by the daemon as the welcome feature
  `needsIgnore`. It does one thing, and an older daemon ignores a type it does not know.
- **B: `agent.open {id, reason: "ignore"}`.** No new type, but an older daemon reads an unknown reason as a tap: it
  would open and focus the agent, the opposite of "I know". It also mixes two purposes in one message.
- **C: `clarify` or `voice.begin`.** Both reach the agent by design.

No existing message closes a row from a dial: `notif.read` marks Notices drawer entries read and nothing else.

## The design

### The Pro (`devices/harness-pro/firmware/`)

- **With `needsIgnore` in the welcome,** the ✕ hit (`POD_A_NEED_ASIDE` from `ph_need.c`'s ✕ only) becomes a clear of
  the page's row:
  - the Pro sends `needs.ignore {id}` with the row's id;
  - it drops the row from its list at once, as a row whose Reply reached the agent goes, and the page follows by the
    same rule (`ht_needs_replace`/`may_follow` after a send): the next open or due row, k/N one less, or the card screen
    closes when none is left. That rule opens the next row even one that waited in Notices alone, as in the mockup
    Diego picked from ("→ next card"). *Builder06's call, corrected 2026-12-11.*
- The daemon answers each press with that dial's list (below), so a refused press brings its row back: at once, or, for
  presses refused as too fast, as their second ends. A frame already on its way when the person pressed can show the row
  again for that moment, until the answer's list arrives.
- **With no `needsIgnore`** (an older daemon), ✕ closes the screen and keeps the row, as today. Nothing else would
  clear it on the other dials.
- **The side button and the swipe up** keep calling `pod_card_aside`, unchanged.
- **The ✕ action gets its own name** (say `POD_A_NEED_IGNORE`), so the set-aside action stays only for the button and
  the swipe. The ✕'s old set-aside path and its tests go. The tests that use the set-aside state through the button or
  the swipe stay.
- **Nothing is added to the layout.** The ✕ looks as today.

### The cable (`devices/harness-pro/docs/cable.md`)

| | |
|---|---|
| Feature | `needsIgnore` in `welcome.features`, beside `needs` and `needsText` (14 names at most to a Pro) |
| Message | `needs.ignore` (dial to daemon): `{t:"needs.ignore", id}`, `id` 1..15 B, a row of the last `needs` frame sent to that dial |
| Answer | that dial's `needs` list, at once, whether the press was taken or refused as unknown (as a refused `clarify` is answered), so a lost frame or a refused press never leaves the Pro without the row. A press refused as too fast gets no answer of its own: the presses refused in a second are answered with one list as it ends |

### The daemon (`cli/src/cable/`, the devices process)

- **`cableSession.ts`** handles `needs.ignore` only when the dial said `needs`. The id must be a row of the last
  frame sent to that session, like `needs.text`. Rate: 4 a second per session, like `needs.text`. One log line, at
  most once a second per word: `cable: needs.ignore · card|wait|pane|unknown|fast`, with no id. A press refused as too
  fast builds no frame: when presses were refused in a second, one list goes to that dial as it ends, on one timer per
  session, cleared when the dial goes or the session stops, and none while no press is refused (review of #5179: a
  looping dial had the daemon build and queue a frame for every press).
- **A card:** the host calls a new `Notices.ignored(id)`, which drops that card with the end `ignored`. It is the same
  `drop`/`remove` path as `done`: the store, every dial's `needs` frame, `question.close` and the log
  `[device] notice · ignored`. It does not call `reminder.closed()`, which counts an agent's own `--done`: the card
  leaves the reminder's view with the store, and the ignore counters count it. `ignored` is a new `NoticeReason`, not in `ANSWERED`: the agent got no answer.
- **A wait or a pane question:** the host calls `Needs.ignore(id, kind)`, which looks only among that kind's entries,
  the kind of the row the dial was sent. It sets `hidden` on that `Wait` or `Pane` entry,
  and `waitRows()`/`paneRows()` skip hidden entries. The mark lives on the entry and goes when the entry goes: the
  prompt ends, the agent leaves, or a new request takes its place. The maps are already bounded per agent, so this adds
  nothing that grows. Then `needsChanged` sends every dial its new frame.
  - **A wait's mark clears on each new prompt its hook reports**, even with the same text: the hook can report a new
    prompt while the old wait never closed (`observed.ts`), and a mark kept then would hide it. `Needs.waits()` gets
    a per-prompt marker, a new count of the prompts the hook asked (not `Entry.heard`, which also counts the
    Notification hook about 6 s later and would bring an ignored wait back), and clears `hidden` when it changes. A pane's
    mark goes with its request, as another request is another entry. *Builder06's call.*
- **The live question stays** (the leader, 2026-12-11): a wait or a pane question also shows on a round dial as the
  agent's own question (a `question` frame), and a pane question's frame stays on any dial it is shown on. That is the
  prompt itself, as its app or pane shows it, so an ignore leaves it. A Pro or a Max says `needs` (the Max's cable is
  `pro_cable.c`'s), so it is never sent a wait's `question` frame, only its row. ✕ hides the Needs-you row on every
  dial that has one.
- **Once only:** an id already gone, or already hidden, changes nothing and counts nothing.
- **An ignored waiting card** still ends its wait in the existing measures as `gone` (`waitingOutcome`, `waitEnded`); the
  ignore counters below count it apart. *Builder06's call.*
- **Nothing to the agent:** none of this calls a route, `questions.answer`, a write to a pane or a voice/clarify send.

### Measures

A usage counter per row kind, `dial_needs_ignored_card|wait|pane`. It follows the `dial_notice_*` pattern in
`dialUsage.ts`, its contract `dialUsageContract.ts`, its byte-identical twin `backend/src/types/dialUsage.ts`, and
`docs/product-measurement.md`. No id, agent, line or app.

## Tests that fail first

1. **Firmware** (`test/test_ph_glue.c`, `test_pod_card.c`): with `needsIgnore`, a ✕ tap sends `needs.ignore` with the
   page's id, drops the row and follows as after a send: the next open or due row with k/N one less, or the card
   screen closes, by the after-send rule. Without `needsIgnore`, ✕ sets aside as today.
   The side button and the swipe up still set aside.
2. **Firmware feature parse** (`cable_features.c` test): `needsIgnore` is read, and 14 names still parse.
3. **Daemon** (`cableSession.spec.ts`): `needs.ignore` of a card ends it with `ignored`, and every session's next
   `needs` lacks it. Of a wait or a pane question, it hides the row on every session until the prompt closes. A new
   prompt of that agent shows again, a new prompt with the same text too. The second press is a no-op with no count.
   Every press taken or refused as unknown is answered with that session's list at once; the presses refused as too
   fast in a second, with one list as it ends. A round dial's `question` frame for an ignored wait or pane question is
   not closed. An unknown id, a session without `needs` and a fifth press in a second are refused with their log words.
4. **Nothing reaches the agent** (`cableSession.spec.ts` with the host fakes): after each ignore, no route, voice,
   clarify, `questions.answer` or pane write was called.
5. **Notices** (`notices.spec.ts`): `ignored(id)` removes the card, counts `ignored` and is not an answer.
6. **Goldens** (`test/golden.sh`): the card page (unchanged); the next card after an ignore, with k/N one less; the
   screen under the card after the last.

## Design (docs/feature-design-rules.md)

Reviewed revision: fba2f0debd (spec approved by Diego-lead, 2026-12-11) and b97a9d66c9 (the final review's fixes,
including the too-fast press change: no answer of its own, one list when the rate window ends, which Diego-lead
accepted). Reviewers: Diego-lead (spec); the final review (two find-only reviewers + a fix-reviewer).

1. **Growth:** a card ignored leaves the store, as a done one does. The hidden mark sits on its `Wait` or `Pane` entry
   and is deleted with it, or cleared by the next prompt. The Pro keeps nothing new.
2. **Concurrency:** the devices process is single-threaded. Two presses (two dials) reach `ignored`/`ignore` one after
   the other; the second finds the row gone or hidden and does nothing.
3. **Read cost:** one `needs` frame to every dial per ignore, as any row change sends now (≤ 7,936 B each).
4. **Scale:** 4 ignores a second per dial at most; each is one map lookup and one frame fan-out to the dials attached
   (a handful). The dial that presses is sent at most about 5 `needs` frames a second for them, however fast it loops:
   one for each press taken, and one as a second with presses refused as too fast ends. A refused press builds no
   frame and reads no row.
5. **Compatibility:** an older daemon never offers `needsIgnore`, so a new Pro keeps today's ✕. An older Pro never
   sends `needs.ignore`. Other dials only see their rows change. The new reason and counters are read by
   `dialUsage` and the backend's types, changed together.
6. **Migration and rollback:** nothing stored changes shape. A rollback of the daemon removes the feature, and the Pro
   falls back to set-aside.
7. **Audience:** a dial can ignore only a row of the frame it was sent, which is this computer's own rows.
8. **Identity:** the press is the person at the dial, as Reply and Clarify are. It acts for no agent.
9. **Failure:** a refused press is logged and answered with the list, which shows the row again: at once for an
   unknown id, and as its second ends for one too fast. A lost press: no answer comes, the row stays gone on that Pro
   alone until the next frame, and the person can press again where it shows.
   A race, narrow (one frame's travel): a wait keeps its row id across prompts while its agent keeps waiting, so a ✕
   still in flight when that agent's next prompt arrives hides the next prompt, until the prompt after it or the turn's
   end. No cable change for it.
10. **Platforms:** the Pro firmware (ESP32-P4); the devices process on macOS, Linux and Windows, tested in CI with the
    host fakes; the real Pro on the Mac Studio after the PM's OTA.

## Left to the builder

The names of the new action, functions and counters within the Naming System; where in `devices.ts` the host methods
are wired; the golden screen names.
