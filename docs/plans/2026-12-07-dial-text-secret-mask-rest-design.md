# Mask secrets in the rest of the agent text that reaches a device

## Intent

PR #4775 masks secrets (`cli/src/lib/secretMask.ts` `maskSecrets(text) → { text, count }`, each match `[secret]`) in
the dial notice, the Claude Code and Codex permission asks, and AskUserQuestion. Its spec
(`docs/plans/2026-12-07-dial-notify-secret-mask-design.md`, Remainder) lists the other producers that put an agent's
text on a device. This item masks them. It is a safety fix that ships at once: a key an agent printed must not show on
a dial on the desk, a phone card or the Wi-Fi device, and must not leave the CLI's processes unmasked to any device.

Order (harness-po): tool steps first, then an outside agent's last answer, then the rest.

## Scope rule (orchestrator, 2026-12-07)

The point is text that shows on a glanceable surface: a dial (this computer's or another's), the Wi-Fi device, and
notifications (lock screen, banner). Text inside the person's own app, behind sign-in and over end-to-end encryption,
is out of scope: the same app shows the raw terminal, so masking a preview there protects nothing and costs the person
their own text. So nothing is masked in the gateway, the phone's in-app preview (`agent_recent`) and its in-app error
card stay raw, and no stored file is rewritten. Two earlier choices stand although they also reach the apps, because
they are the dial's own sources: the recaps service's mask (its cards reach phone cards and the window's recap too)
and the pane question's mask at the screen reading.

## Goals

1. **Tool steps.** The live step line (`Bash · <command>`) is masked as a permission ask is.
2. **An outside agent's last answer** (hooked agents, opencode, Orca's chats) is masked before its 300-character cut.
3. **The rest:** a Harness agent's recaps and summaries (headline, body, long text, the live reply line), the session
   titles and agent names a dial shows, the Wi-Fi device's cards, stream and results, engine error text, the terminal
   activity line, a cloud agent's card, and the window's selection excerpt a dial carries.
4. **A pane question as every client sees it** (the phone's and the desktop's notification, the window, the relay,
   `harness wait`): masked where the pane's screen is read, so the question the core shapes is already masked.
5. A key is never split by a cut so that part of it shows (below, "Text someone else already cut").

## Non-goals and anti-goals

- No mask in the daemon core (`cli/src/core/**`, nor any file in `architecture.coreFiles.txt`). `secretMask.ts` and the
  new helper must not enter `architecture.coreFiles.txt`.
- No change to files #4775 owns: `devices/notice.ts`, `deviceClaude/asked.ts`, `deviceClaude/codexAsked.ts`,
  `lib/secretMask.ts`.
- The Codex asked dedupe key (tool + cut summary) stays as it is (known, out of scope).
- Never refuse: masked text still shows, rings and answers.
- Not masked, on purpose: the voice transcript and draft (the person's own words, from speech to text), toasts and
  `clarify.result` (fixed strings from Harness).
- No mask in the gateway, and no rewrite of recaps stored before this ships (Scope rule).
- The stored full answer (`summaries-fulltext.json`) stays raw: a fork's first prompt reads it
  (`core/agents/fork.ts` `lastAnswer`), and it never leaves the computer as it is stored.
- The hook (`cli/hook/notify.mjs`) gets no copy of the masker: it ships alone, and a second masker is a second way.

## Decisions (orchestrator, 2026-12-07)

1. A Harness agent's cards are cut in the recaps service (`lib/commander.ts`, edge process, not the core), so they are
   masked there, before the cuts. The same card reaches the phone (relay), the window's turn recap and the Wi-Fi
   device, so those show masked text too; the PR body names those clients and platforms. The stored full text stays
   raw; the devices mask it before `deriveLongRecap`.
2. Text someone else already cut (the full text's 8192 B, Orca's preview, the window's 240-character selection
   excerpt, a hook title's 64 characters, Wi-Fi's 16 KB final): drop the partial run at the cut first, then mask. Each
   boundary has a test with a key cut mid-way.
3. Titles are masked in the devices, never in the hook.
4. The Wi-Fi stream masks the whole text so far at each flush and sends only a part that cannot change; no half key
   ever goes out. One test pauses mid-key, then ends. The PR body gives the latency bound.
5. Same cause, added: engine error text, the terminal activity line (devices), a cloud agent's card (cloud process,
   before its cuts).
6. Pane questions (from #4775's review: phone and desktop notifications showed the unmasked text,
   `docs/phone-notifications.md` row 2): masked at the screen reading (option A), in the engine workers for Claude
   Code and Codex and in `lib/legacyScreen.ts` for the other engines, before `lib/questionController.ts` shapes the
   question. `legacyScreen.ts` loads lazily into the core's process (`engines/inProcess.ts`): if the architecture
   test needs a new line for its import of `secretMask.ts`, the orchestrator decides before it is added; `npm run
   test:core` runs either way and its receipt goes in the PR. A test shows that answering a masked option selects the
   right choice in the pane by keystroke or index, never by typing the masked label. `docs/phone-notifications.md`
   line 36 says the question is masked, in the same PR.
7. Another computer's dial reads this one's recent turns (`agent_recent`, `device/deviceFleet.ts` ~347) with their
   stored full text: that computer's devices service masks them before its dial shows them, dropping the partial run
   at the cut first. Recaps restored to a dial (stored before this shipped, or cut) are masked on read in the devices,
   the same way. An engine error raises no phone notification (`docs/phone-notifications.md` row 1 is a badge only), so
   its in-app card stays raw and only the dial's (G) and the Wi-Fi device's are masked.
8. From the plan's questions (2026-12-07): the whole permission prompt (`permission.dialog`) is masked where it leaves
   for the Wi-Fi device (`question.open`, `status`), raw in the screen reading, whose approval ids rest on it; the
   Wi-Fi device's agent list (names, latest headline) and its `recap` request are masked on read, as a dial's restore
   is; agent names from another computer are masked where `FleetRouter` takes them; two options or questions of one
   dialog whose masked labels are equal at the dial's 80-byte cut, or one starts with the other, get their own on-screen
   row number first (`(2) Use [secret]`: the dial keeps a label to 80 bytes and matches an answer by its start) in the
   screen reading, so an answer by label still finds its row; answers go in by the row's keystroke.
   Two questions of one tabbed dialog cannot be compared, as the reading sees one at a time, so a question whose
   words hold `[secret]` (or lost a run to a cut) always gains its place first, `(2) …`: Claude Code's from its tab
   bar, Codex's and agy's from the `Question n/m` line above it (final review, 2026-12-07: two Codex questions that
   differed only by a key read as one, and an answer went to the wrong one). With no counter, or `1/1`, the old rule
   holds; other engines' tabbed dialogs (Command Code's tab bar, boxed dialogs) are not read for a place, a known gap.
   A run broken by the pane's wrap (a line reaching the capture's widest, ending in 8 or more key characters) and a
   permission title Claude Code cut to 160 characters are masked with the cut run dropped.
   Cloud agents (final review): Fo's choices are shown masked and the raw choice is sent back by position; a re-offered
   list is a new question, and an answer to the old one is refused; two choices that mask alike get their place.
9. Builder's calls: the selection excerpt is cut by the window at its end only, so only its end is dropped; an excerpt
   that drops to nothing shows `…`.

## How it works today (survey, 2026-12-07)

| # | Producer | Full text first outside the core | Cuts, in order | Reaches |
|---|---|---|---|---|
| A | Tool step | recaps: `commander.ts` `tool_start`, `e.payload.input` | `primaryArg` 60, `compactArgs` 200; `cableStepFor` 120 code points (devices) | dial, phone, Wi-Fi `turn.tool` |
| B | Outside agent's last answer | devices: `observed.ts` `readAnswer`, `scanOnce` answers; `opencodeSource.ts` ~452; Orca: `orcaChatSource.ts` `answerOf` (Orca's own preview) | `cutAnswer` 300; `deriveAnswerCard` 180/250; `deriveLongRecap` 1200 | dial |
| C | Harness recap and body | recaps: `startSummary` and catch-up (`commander.ts` ~853, ~942) | `deriveTurnSummary` 180/250; `splitSummary` 2000 | dial, phone, window recap, Wi-Fi |
| D | Live reply (`update`, `reply_text`) | recaps: `playerUpdate`, a rolling 4096-character tail | `latestUpdate` / `replyTail` 188 B; `clipUtf8` 188 (devices) | dial (Pro), Wi-Fi card without `update` |
| E | Full text (long recap) | recaps cut the stored copy to 8192 B with `…` (`commander.ts` `clipBytes`, ~281, ~1124); the core attaches it, or a cloud agent's `said` (`core/main.ts` ~3426) | `deriveLongRecap` 1200 / 3600 B (devices) | dial; Wi-Fi `turn.summary` |
| F | Titles and names | devices: `observedTitle.ts` (Claude app, Codex threads, Orca tabs and chats, records); opencode's titles (`opencodeSource.ts` ~60, ~474, ~571); a pane's title a terminal host reports (`observed.ts` `nameOf`, e.g. Rex `rex.ts` ~238); hook titles arrive cut to 64 by `notify.mjs`; Harness agents' `core.agents.displayName` | 64; `whoIs` 39 B | dial |
| G | Engine error text | devices: `cableEventFor` `error` text (from `core/cardText.ts`) | none on the dial path | dial |
| H | Terminal activity line | devices: `activityText` / `activitySnapshot` (`services/devices.ts` ~1477) | none in the session | dial |
| I | Cloud agent card, question, activity | cloud process: `cloud/service.ts` `said` (and its restore, ~421), the question from its last words (~211), its activity text (~198, ~241) | `SAID_MAX` 4000; question 500; `cloudCard` 180/250 | dial, phone |
| M | TodoWrite checklist items | recaps: `commander.ts` ~524 | none | dial |
| J | Wi-Fi device | devices: `lib/autonomous-device/stream.ts` (`text_delta`, tool input), `service.ts` `recordResult` (`resultEvidence.fullText`), the card from the core | stream chunks of 4096 B / 250 ms; final 16 KB; tool input 1024 B; result text 200 | Wi-Fi |
| L | Pane question | engine workers (`engine-claude`, `engine-codex`) read the pane's dialog; the other engines' `lib/legacyScreen.ts`, loaded lazily in the core's process | `lib/questionController.ts` shapes it (core) | dial, window, phone (relay), `harness wait` |
| K | Selection excerpt | the window sends the first 120 characters, spaces collapsed, no ellipsis (`desktop/lib/widgets/terminal_panel.dart` ~1482, ~1589); 240 is the daemon's check (`cable/windowSelection.ts` ~125) | the window's cut, at the end only | dial (`selection.state`, `carry.state`, `voice.search`) |

## Design

### One helper for cut text

A new pure module beside the masker, `cli/src/lib/secretMaskCut.ts` (no imports but `secretMask.ts`):

- `maskCut(text, { head?: boolean; tail?: boolean })` → `{ text, count }`. When `tail` is set, the run of
  non-space characters that touches the end is dropped (the cut may have split a key there), then the rest is
  masked; `head` does the same at the start. An ellipsis the cutter added (`…`) is kept after the drop, so the reader
  still sees that the text was cut. A run that a shape already matches whole is masked, never dropped.
- Each caller knows whether its text was cut: by the cutter's ellipsis, by its length at the cap, or by its own
  record. The builder picks the signal per caller and names it in a comment.

### Where each is masked

| # | Mask point (process) | How |
|---|---|---|
| A | recaps: `commander.ts` `primaryArg` and `compactArgs` | mask each string value before it is flattened and truncated |
| B | devices: `observed.ts` before `cutAnswer` (both reads), `opencodeSource.ts` before its cut; Orca's `answerOf` with `maskCut(…, { tail })` when the preview does not end in a sentence end or white space | `maskSecrets` on the whole answer |
| C | recaps: `commander.ts` before both `deriveTurnSummary` calls and the injected `summarize` | `maskSecrets` on the turn's whole text |
| D | recaps: `latestUpdate` and `replyTail` | take the paragraph, `maskCut(…, { head: <playerUpdate was cut to 4096>, tail: <turn still open> })`, then the 188 B cut. While the turn is open the last run may still be arriving, so it is held back until white space follows it or the turn ends |
| E | devices: before `deriveLongRecap` (`CableSession.fullField`, and the Wi-Fi card's `fullText`) | `maskCut(…, { tail: <stored copy at its 8192 B cap> })` |
| F | devices: `observedTitle.ts` masks before its 64 cut; a hook title at 64 characters counts as cut (`tail`); opencode's titles and a pane's title (`nameOf`) masked whole; `displayName` masked whole | one place each |
| G | devices: `cableEventFor` `error` text | `maskSecrets` |
| H | devices: `activityText` / `activitySnapshot` wiring | `maskSecrets` |
| I | cloud: `cloud/service.ts` where `said` enters, before `SAID_MAX` and the question's 500 cut; its activity text; `said` read back at restore | `maskSecrets`, so `said`, its card, its question and the full text the core attaches are masked |
| M | recaps: the TodoWrite items in `commander.ts` | `maskSecrets` on each item |
| J | devices: Wi-Fi stream, tool input, result | below |
| L | engine workers and `lib/legacyScreen.ts`: the question's words in the screen reading (`ScreenReading.question`) | `maskSecrets` on each question and option, before the core shapes it. The core matches an answer against a reading masked the same way, and keys the pane by row, so the answer goes in by keystroke or index |
| N | devices: another computer's recent turns (`deviceFleet.ts` ~347, its `recap`, `text` and `fullText`) and the tiles restored to a dial (`CableSession.pushRestores`, `storedFullText`, `cableHost.ts` ~1591) | `maskCut(…, { tail })` on each cut field as it is read, the same on both sides of `storedFullText`'s equality check |
| K | devices: where `selection.state`, `carry.state` and `voice.search` read the window's excerpt | `maskCut(…, { tail })` when the excerpt is 120 characters or more (the window's cut) |

### Wi-Fi stream (J)

- `stream.text`: each subscription keeps the turn's raw text so far (bounded as `turnText` is) and what it has sent.
  At each flush it masks the whole raw text, takes the masked text up to the last white space, and sends only what
  extends what it already sent (the sent text stays a prefix). A part that would not extend it waits. At the turn's
  end it sends the rest, masked whole. Latency bound: the last unfinished word, or the part a later match may still
  change, until white space follows it or the turn ends; never more than the turn.
- The raw text is kept per agent (bounded as below), never per subscription. A subscription that joins mid-turn starts
  from a baseline: the masked text so far, never sent; it sends what comes after it from the next white space.
- A line that starts `-----BEGIN` is held back until the line ends: a private key's match starts at those words, so
  sending them first would leave the masked text no longer extending what was sent.
- Past 16 KB the masking runs on a sliding window that starts at a white space at least 1 KB behind what was sent, so
  a long turn keeps streaming.
- If the masked text still does not extend what was sent, the part after it waits for the turn's end; the frames
  joined then equal the final masked text whenever no shape crossed what was sent.
- `stream.final`: the kept text is masked whole before its cut; once it reached its 16 KB cap, `maskCut(…, { tail })`.
- `stream.tool` input: each string value masked before the 1024 B cut.
- `recordResult`: `fullText` masked before the 200-character `text` and the size checks; the masked text is what is
  sent.
- The `turn.summary` card's `fullText` from the core: as E.
- `agent.error`'s text (`service.ts` ~567): `maskSecrets`, as G.
- `question.open`: the questions come masked from the screen reading (L).

### Equality checks

A text compared with another must be masked the same way on both sides (survey risks): `storedFullText`
(`newest.text === text`), `extendShortRecap` (a prefix match between the recap and the full text) and the catch-up
dedupe (`fullTexts[0] === clipBytes(text)`, which stays raw on both sides). The builder keeps each check true, and a
test shows a summary with a key still gets its long text.

### Core boundary

No file under `cli/src/core/` changes. `lib/commander.ts` runs in the recaps service and `cloud/service.ts` in the
cloud process; both are reached from the core only through the inline door when services run inside the core
(`HARNESSD_SERVICES=none`, Harness OS). `architecture.spec.ts` keeps no list of the files that
door loads (its walk skips the dynamic import of `services/inline.ts`), so nothing is added for them. The Wi-Fi code
(`lib/autonomous-device`) loads through the same door when it runs there. `lib/legacyScreen.ts` (L) is loaded through
`engines/inProcess.ts`; if the test asks for a line for its import of `secretMask.ts`, the orchestrator decides first.

## Tests (red first, per producer)

Each producer has a test with a key in its text (shown `[secret]`, no key in any frame or card) and a key right at its
cut boundary (no fragment of the key shows):

- A: a Bash command with `Authorization: Bearer <token>` and one with `export OPENAI_API_KEY=sk-…` where the key spans
  the 60-character `recap` cut and the 200-character `detail` cut; the dial's step line holds no fragment.
- B: a hooked agent's answer with a key across character 300; opencode's; an Orca preview ending mid-key.
- C: a turn whose answer holds a key across the 180 and 250 cuts; the summary card, the `turn_summary` and the stored
  recap hold `[secret]`.
- D: a reply streaming a key in two deltas: no `reply_text` card or `update` shows a fragment; a `playerUpdate` whose
  4096 head cut splits a key.
- E: a stored full text at 8192 B ending mid-key; the long text holds no fragment, and a summary with a key still gets
  its long text.
- F: a Claude app title, a Codex thread name and an Orca tab title with a key across 64; a hook title of 64 ending
  mid-key; a Harness agent name with a key.
- G, H: an error text and an activity line with a key.
- I: a cloud agent's words with a key across 4000, across the question's 500 and across the card's cuts; its activity
  text; its words read back at restore.
- M: a TodoWrite item with a key.
- N: another computer's recent turn whose stored full text ends mid-key at 8192 B; a restored recap whose 180 cut
  splits a key; a restored summary with a key still gets its long text.
- J: a subscriber joining mid-key; a PEM key streamed line by line; a stream past 16 KB with a key across the window's
  start; a stream that pauses mid-key and then ends: no `stream.text` frame ever holds a fragment, and the frames joined
  equal the final masked text; a final past 16 KB ending mid-key; a tool input across 1024 B; a result's full text.
- K: an excerpt the window cut through a key at its end; one that drops to nothing shows `…`.
- L: a Claude Code, a Codex and one other engine's dialog whose question and an option hold a key: the reading and the
  `commander_question` hold `[secret]`; answering the masked option from a client selects that row in the pane by key
  or index, and no keystroke types the masked label.

## Approaches

- **Mask at each producer before its cut, in the process that cuts (chosen).** Several small points, each beside its
  cut; the recaps and cloud processes take a Harness agent's and a cloud agent's text, the devices the rest.
- **Mask only in the devices.** One process, but its Harness text is already cut there, so a key split by a cut would
  show in part; rejected.
- **Mask at `CableSession.send`.** After every cut and against the stored words; rejected (#4775's spec).

## Left to the builder

- The "was it cut" signal per caller, and the exact test files.
- Whether `maskCut`'s drop keeps the cutter's ellipsis or adds one.
- Where the Wi-Fi card's full text is masked (`core/wifi.ts` only forwards; the mask sits in the devices' Wi-Fi code).
