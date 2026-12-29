# Phone chat: a picked picture is seen in the box (#6162, step 1)

On the phone alone, for the build after 105. The full version (kept on the phone until Send, with a cross) goes on beside it.

**What it is for.** A person picks a picture, sees nothing, and thinks that it wasn't picked. In fact it went into the agent's prompt at once, in the terminal under the chat.

**The idea.** A picture goes where and when it goes today, and the computer does what it does today. New is only that the box shows it. A small picture without a spinner needs no words: it goes with this message, as in any chat. Nothing claims that the agent has it, as the computer only says that it pressed the paste key.

```
On its way                      There                           Not sent
+----------------------------+  +----------------------------+  +----------------------------+
|                            |  |                            |  |            (x)             |
| [ o ]                      |  | [pic] [pic] [notes.md]     |  | [pic]  [ ↻ ]               |
| Fix the button             |  | Fix the button             |  |       Not sent             |
| (+) Claude Opus  (mic) (^) |  | (+) Claude Opus  (mic) (^) |  | Fix the button             |
+----------------------------+  +----------------------------+  | (+) Claude Opus  (mic) (^) |
                                                                +----------------------------+
```

| | What it shows | A tap |
|---|---|---|
| Picked, on its way | small, dimmed, with a spinner | opens it large |
| The computer pressed the paste key | small, no words | opens it large |
| It surely never got there | dimmed, the try-again arrow where the spinner stood, `Not sent` under it in the danger color, and a cross on its corner that takes it off | sends it again |
| Nobody can say | dimmed, the same cross, no arrow, and under the row the line of today: `The picture may still be in the agent's prompt. Check before adding it again.` | opens it large; no second try, which could put it in twice. The cross takes it out of the box alone, which is all it can do |

**Surely not sent:** the computer refused it before it began, or the line broke or went quiet before the last piece had left the phone. **Nobody can say:** the last piece had left, and then came an error, a lost line, or no answer. Slow is no failure: the spinner turns as long as the computer takes pieces; after 30 seconds without one the phone gives up, as today.

**Several:** side by side, in the order they were picked; one row for pictures and files, which scrolls sideways. The newest is in view, and one that fails is brought into view; once nothing is on its way any more, a `Not sent` out of view is brought back, for Send goes without it and the person must have seen that. Never while a finger is on the row. The box grows by that row and by what is said under it, and keeps as many lines for the words as there is room for, the cursor's line always in view. A second one picked while the first is on its way isn't lost any more, as it is today: it waits its turn and starts a second after the first was pasted, since the agent reads the clipboard by itself after the key. A short break in the line is waited out, six seconds at most, before the one whose turn it is fails. Up to 10.

**When it leaves the box:** with the next message, once that has left the phone; one that is `Not sent` stays. If that message comes back, its words are in the box again with the line of today that the picture may still be in the prompt.

**The chat left meanwhile:** the pictures are kept with the agent's words, in memory. Back in the list, one on its way goes on. If another agent is opened and this one's terminal closes, it is cut off: `Not sent`, or nobody can say, by the rule above. The app started anew shows nothing. While the agent's terminal is in use by another app, a pick takes it back, as a person's own act; one that only waits its turn never does.

**Somebody sends from the computer, or another phone, meanwhile:** the app can know it from what it reads anyway. That message comes into the chat with a mark, `[Image #1]`, and the pictures sent before it leave the box. It can't know when somebody only clears the prompt there: the picture stands in the box until the next message. This is showing only: no new request, nothing new asked of the computer.

**Send while one is on its way.** The words never go without the picture by themselves. Send pressed: the words stay in the box, and the button turns.
- **Pasted:** the words go, a second after the paste key, as the agent reads the clipboard by itself after it.
- **Not sent, or nobody can say:** the words stay in the box, with what the row says. The person decides: Send pressed again sends the words alone. A picture that is `Not sent` never went, so it stays in the box; the cross or a second try is theirs.
- **Typing on, `+`, or leaving the chat,** takes the press back: the words are the draft they are.

There is no time limit of its own: the picture's giving up is the end of it. Words spoken into the mic go at once, as today; a picture still on its way stays in the box.

**Bounds.** Up to 10 an agent. In memory is only the small picture. The large one is made when its turn comes and let go as it ends, so there is never more than one. A tap opens the picker's own copy, which the system leaves in the app's cache today, by the page that shows a picture from the terminal. Nothing else is on disk, and nothing in a log or a count.

**The look** is the app's own: the box as it is, the spinner, the danger color, the caption size. New are the small picture, the file's card and the small round cross on their corner; they go into the design doc and its gallery with this. Every touch area is at least 44 points each way and none lies over another's: the cross's reaches 12 points in over its own picture, and the row leaves the room for the rest.

**Settled with the leader:** Send waits as above; a picture that is `Not sent` has a cross, and one nobody can say of, or it could never be taken away; files stand in the same row, a card as high as a picture with the paper clip and the name on up to two lines, cut in its middle so that its ending shows, with the same states, for they vanish today just as pictures do. The words stand in the box itself, without the field's own frame and gray that the app's theme draws there today.

**Other ways, not taken.** Keeping the picture until Send and then sending it today's way: the words would follow in the same moment and could go without it. Reading on the phone's copy of the terminal that the agent shows the picture: it would say more, but needs each agent's own reading, which the full version has on the computer.

**Not in it:** taking a sent picture off, a picture without words, choosing several at once in Photos, the picture in the sent message. All of that is the full version's. The terminal view's own picture key stays as it is.

**Tests, red first,** by the real page as a person uses it: picked and seen at once; each row of the table; two, the second picked while the first is on its way; Send pressed with a spinner, then pasted, not sent, unknown, typed on, left; the message sent, and come back; left and opened again; another agent opened in the middle; a message from the computer with a mark, and one without; a new session. Pictures of each state in light and dark, on the smallest iPhone with the keyboard up, and at the largest text.

**Platforms:** iPhone and Android, one code, with every computer that takes a picture today.
