# A message from the app that couldn't be delivered says so (#6057)

Status: approved by the leader on 2026-12-23, size full. "What the person sees" is settled too, with the
product owner's changes. The frames are agreed with Builder09 on the issue.

## Why

A person sends a message from the Desktop's message box or the phone's chat. The box clears. When Harness could not
deliver it, it says why in an `error` frame that neither app reads, so the message is gone and nothing says so. Seen in
a widget test of each app at main `93e77d3b14`: the box is empty and the words are nowhere.

On the Desktop this is about agents on another computer, and a new agent's first task. A pane on this computer has no
message box.

## Goals

1. A refused message says so where it was sent, in Harness's own words.
2. Its text comes back without typing it again.
3. Only the app that sent it shows it.
4. A turn's `error` is never shown as a message's.
5. A message that waits doesn't look sent.
6. The dial, older apps and older computers stay as they are.

Not goals: sending again by itself; keeping text on disk; a message lost at a restart (#6058, which builds on this);
messages to another account's shared agent from the phone, which have an answer already.

## What the person sees

One line right above the message box, in both apps, and the text back in the box. It is what the phone's shared chat
does today when a message did not go (`ChatFlash`, and the words stay in the composer). No new button.

| What happened | The line | The box |
|---|---|---|
| Sent | nothing | stays empty |
| Still waiting after 2 s | `Waiting to send`, or Harness's words for why it waits; `3 messages waiting` for more than one | stays empty |
| Refused | Harness's words, in the error ink | the text is back |
| Not known if it was sent, and not in the conversation | Harness's words, or `This may not have been sent. Check the agent first.` | the text is back |
| Left in the agent's own prompt: typed, its Enter not pressed, or changed there | Harness's words, which say how to send or clear it there: `Not sent: Claude Code asked you a question first. Answer it, then press Enter in its terminal to send your message, or clear it there.` | stays as it is: the text back here would be sent twice |
| Stopped by the person, typed before the Stop | nothing | stays empty |
| Stopped by the person, not typed yet | `Not sent: you pressed Stop while it waited.` | the text is back |

- **Text comes back above anything typed since**, with a blank line between, and the caret stays where the person is
  typing. Nothing is lost and nothing asks them to choose. Several come back in the order they were sent.
- The error line stays until the person sends or empties the box. It takes the lines it needs and is
  never cut: the longest is about 160 letters, 240 with a picture's words on the phone, and what to do comes last.
- **A message refused for an open permission or question** (`question`, below) loses its line sooner (#6124): when that
  question closes (`commander_question_close`, or no longer in `commander_questions_open`), when another takes its place (a
  `commander_question` with another id: no close is sent then), or at the turn's end, not one replayed. The text stays in
  the box and nothing is sent. Any other refusal's line stays as above.
- **The line of a message left in the agent's prompt** gave the box nothing back. It goes at the next send, at the
  agent's next turn, and at the person's Enter in that agent's terminal here, unless a question of the agent's is open:
  that Enter answers it. A message that joins the turn that runs starts none, and the computer says no more of it. For an
  Enter pressed at another computer, the end of a turn reads the conversation once: there since it was sent, the line
  goes; not there, or no answer, it stays. Neither touches the line of a message refused without a `question`.
- 2 s is how long the app waits before it says `Waiting to send`, so an ordinary send does not flicker. It decides nothing.
- What came back belongs to the agent, not to the widget: a person who was looking at another agent finds it when they
  return. The line shows with the message box hidden too, so one that
  waits never looks sent; a hidden box opens only for text that is back or left in the agent's prompt.
- **The phone's terminal view** has no message box. A spoken message or a first task refused there shows the words in
  the line above the mic, and a tap sends it again, as a kept voice take does today.
- A message that starts with `/` never reads `Waiting to send`: a slash command starts no turn, so Harness is sure of it late.
- A message Claude Code or Codex takes while it works counts as sent: it never reads `Waiting to send` until the turn ends.
- A picture or a file added with the phone's `+` doesn't come back with the text. The line then ends `The picture may
  still be in the agent's prompt. Check before adding it again.`, or `The file …`.
- A screen reader hears the line (a live region).

## The frames

As agreed on the issue:

- `message` gets an optional `messageId`, a random UUID.
- `message` gets an optional `engine`: what its sender saw in that pane (#6067). Only a plain Terminal reads it: it takes the
  words when `engine` is `terminal`, and refuses them, nothing typed, when they were meant for an agent that has ended there or
  when no known engine is named.
- `message_outcome` `{ messageId, state, message?, question? }`, once, with `sent`, `refused`, `in_prompt`, `unknown` or `cancelled`.
  `refused`: nothing of it was typed. `in_prompt`: typed, and still in the agent's own prompt, whether its Enter was not
  pressed or was not taken; Harness or the next Enter there may still send it. `unknown`: typed, and not seen taken.
  `cancelled`: typed, then stopped.
  `question` `{ id? }` only when it was `refused` because a permission or question is open (#6124): `id` is the `requestId`
  that question's `commander_question` carried, left out when not known.
- `terminal_capabilities` says `messageOutcome: true`. Without it the app does as today.
- Over the relay it is sealed, and the apps drop one that comes in the clear.
- `error` stays for older apps and for turns. An app that has `message_outcome` shows nothing for it.
- **"Send again" of unedited text whose outcome was never heard keeps its `messageId`.** Edited text, or text whose outcome
  was heard, gets a new one.

**`state: 'waiting'` with words ends nothing.** It is said before the ending as often as its reason changes, never
again for the same reason. The core already tells a person why a message waits
(`messageWaitsText`, `messageBehindText`), in the same `error` frame. With only the four endings those words would be
lost, and they name what the person must do ("Press Enter in its terminal to send that one, or clear it there").

## The core

- The receipt that travels with each message (`MessageReceipt`) carries the outcome. It gains the words, given where
  `onError` is called for that message now.
- **The `messageId`s taken and not yet answered are the input controller's own state**, per agent, for the messages it
  holds, is writing, or has typed and waits to see begin. A copy of an id already there is dropped and told why the first
  waits. An id leaves when its outcome is said, but one that was `sent` stays, among the last 256: when that word was lost
  on the way, the copy hears `sent` again and is not typed. The queue alone is not enough: a message being typed, or waiting for its turn to begin, is in no queue, and a
  second copy would be typed too. Ids only, in memory, within the limits the queue has.
- Every way a message can end must say an outcome, or its id would stay and block "send again". A test per ending,
  including an agent closed, a host move that ends, and a throw.
- Sent, though no turn of its own begins with exactly its words: one typed into a running turn, or right behind another
  whose turn has not been seen yet; one that went with a picture or a draft its prompt already held; one typed into a
  plain Terminal; a slash command whose Enter went in. The usage counts of each stay as they were.
- A message is never typed twice, and its text is never put back in the box after it was sent.
- A cloud harness answers from the result of `cloud.deliver`.

## When it isn't known

After a lost connection with no outcome heard, and before it gives text back for any `unknown`, the app reads the end
of the conversation once. A person who presses Enter in the agent's terminal, as told, ends as `unknown`: Harness finds
the prompt empty and can't tell sent from cleared. The app reads it (the phone's chat does so already; the Desktop asks `session_tail`). If
the text is there and was not when it was sent, it was sent. Otherwise it is "not known". An outcome that comes later
wins: `sent` takes the text back out of the box if it is still there unedited. A slash command leaves no line in the
conversation, so one whose outcome was lost reads as not known. Nothing more is built to find out.

If the person closes the app before the outcome, the text is gone, as today.

## Design checks

- **Growth.** The core keeps at most 256 ids; those not answered yet are within the queue's limits. The app keeps at most 20 unanswered messages
  per agent, in memory; it drops them with the agent.
- **Concurrency.** The core's ids are read and written in one step as the message comes in. The first copy's outcome
  answers for both.
- **Read cost.** One read of the conversation's end per agent with an unanswered message, after a reconnect or
  an `unknown`, and one at a turn's end while the line of a message left in the prompt stands. No poll.
- **Scale.** One small frame per message sent.
- **Compatibility.** Old app, new core: sends no id, hears `error` as today. New app, old core: no capability, as today.
  The backend forwards the frame as it does `error`; the plan checks this with a test.
- **Migration and rollback.** Nothing is stored. Core and apps ship in any order.
- **Audience.** The frame goes where `error` goes today. It has a random id, a state and Harness's own words; never the
  message's text. The text stays in the app that sent it.
- **Logs.** No text, words or `messageId`, with a test. The state may be logged.
- **Measured.** The outcome counts there are today stay as they are; nothing new is counted.

## Approaches

1. **Text back in the box, a line above it (chosen).** It is the phone's own way today, and needs no button.
2. A bubble per message with `Send again` and `Delete`. Clear on the phone, but the Desktop has no chat to put it in.
3. Keep the text in the box until it is sent. Simplest, but the person can't write the next message while one waits
   behind a turn.

## Tests

- **Red first, a click-through in each app:** type, send, the refusal comes; the words show and the text is back.
  Then: another agent's outcome, and a turn's `error`, show nothing; waiting, not known, left in the agent's prompt, several at once, an old computer.
- Left in the prompt by a question mid-turn: the Enter that answers it leaves the line, the next one takes it with no new
  turn; a turn's end finds the message, doesn't, or has no such line and reads nothing.
- A message taken by Claude Code or Codex mid-turn never shows as waiting; a message with a picture or a file says so when
  that doesn't come back.
- **Core:** each ending gives one outcome; the same id twice is typed once.
- **One end-to-end run** in an isolated daemon with a stand-in Claude Code that has a permission open: a real `message`, a
  real `message_outcome`.
- The design doc and the gallery get the line in the same pull request.

**Platforms:** the core on macOS, Linux and Windows; the Desktop on macOS, Windows and Linux; the phone on iOS and Android.
