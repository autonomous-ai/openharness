# The personal decision model

Chief can use a personal model to predict what you would choose. The code is in `cli/src/chief/decide/` on your computers and
`devices/harness-pro/training/` on the learning server. See [chief.md](chief.md).

## Learning from old sessions

Learning is off by default. Run `harness chief history` to check, `harness chief history on` to enable it, or
`harness chief history off` to stop. By voice, say “Learn from my old sessions” or “Học từ phiên cũ” and confirm.
“Stop learning from my old sessions” or “Đừng học từ phiên cũ” stops it immediately. Where others are present, Chief
checks who spoke as it does for a mode change. A confirmation there must name Chief.

When enabled, Chief reads old Claude Code and Codex sessions across your computers. The model that reads them sees
the relevant exchanges. Chief also sends decisions, including new ones, to the learning server described below.
The most recent choice in `settings.jsonl` applies across your account. A computer that was offline takes it when it
next syncs. Existing accounts keep learning if the local record shows an imported decision, a personal-model pick,
`enough: true` or an accepted upload (`trained: true`). A key alone is insufficient. An unreadable record leaves learning off.

Off stops session reads, page requests and replies, and requests to the learning server, including state checks and
predictions. Chief drops pending pages and uploads. It still advises from decisions it observed itself. Without a new
personal-model pick, Auto leaves the decision to you. Turning learning off does not erase data already kept.

To check the default on a checkout, run this from `cli/`. The tests use temporary account folders, a made-up session,
a stand-in model and a stand-in peer. They assert zero transcript or session-index opens, zero page requests, zero
learning requests and no new training key.

```sh
node_modules/.bin/vitest run src/chief/brain/brain.spec.ts src/services/devicesChief.spec.ts --maxWorkers=1 -t 'history off'
```

## Three modes

At the top right of DECISIONS stands the mode, one word. A tap goes to the next: **Advice**, then **Auto**, then **Ask**, then Advice again. Everybody
begins with Advice; who has come to trust it goes to Auto.

| | What waits for them | What they hear | A bare "yes" |
|---|---|---|---|
| **Advice** | every decision | the question, and what Chief would do: "Site is ready. Open it now, or on Monday? I'd say Monday." | takes the advice |
| **Auto** | only what Chief is not sure of, or may not decide | that one, as in Advice | takes the advice |
| **Ask** | every decision | the question alone | as the question says |

- One mode for the person, on every computer and Pro of theirs, from the moment it is changed. By voice as well: "go to auto", "just ask me", "give me
  your advice", "which mode are you in?", in both languages, by code. Where others are about, anybody can say that: it is changed once the judge of whose
  words they are says that they were to Chief. With no verdict nothing changes and Chief asks, "Switch to Auto?", and a yes counts as every yes does:
  by itself at home, with the name among others ("Yes, Chief."). A tap on the Pro changes it at once, and to tell which mode it is nobody is asked.
- **Advice** is one short sentence behind the question, never before it, and its reason only where there is one of a few words. Where the pick is not
  there yet, the question goes without. "Why?" has the reason, as today.
- Where the advice is the question's "no", it is said as what is done ("I'd keep it."), and as the answer goes they hear which one went ("Keeping it.").
- What may be to either is said back, and nothing goes: a "no" where Chief would not do it either, "do it" where it would not, "yes, but only for the
  team", and a bare yes to what cannot be taken back where the question itself would have had the other. "You decide", "me too" and "good call" are
  yeses to the advice (`understood` in `brain/heard.ts`, `decide/yesTo.ts`).
- It counts where they heard it, and as long as the question stands, also at another computer. Cut off before it, their yes is to the question alone.
- Their own words stand over it and go as they are. The agent is told what Chief had said, so that "until Friday" can be read.
- The row on the Pro and the voice have the same pick (`decide/advice.ts` `pickOf`): their own model's, else the one made with their past calls, else, after
  20 seconds, the look's.
- In Ask they still get Chief's view when they ask for it.

### What Auto decides

All of these, else it is brought as in Advice. Code holds them, right before the words go:

1. The mode is Auto now, the decision is open, nobody has answered, and its agent still waits for it.
2. Their own model picked, at least as sure as the bar of the night that made it (`enough: true` on the decision, set by `brain/better.ts` as the pick
   is made): from there up it had nine in ten right of decisions it had never seen.
3. Its pick is what the agent itself proposes. Chief says yes for them where they would; where it thinks they would not, it asks.
4. It is a small thing that can be made the other way tomorrow (`decide/final.ts`). Not by its kind (`FINAL_KINDS`), nor by a plain word for deleting, paying,
   sending, publishing or letting in, in the question or in any option. And the model says one word on top, "free" or "ask": it holds back what no list of words
   knows ("Say yes to the landlord?") and what only the person can answer or do ("Clap once now?"). Many questions name nothing themselves ("Go on?", "Which
   way?"): the model has all that the agent wrote, as one step of thirty may be the grave one, and the plain words count there too. A message too long to be kept
   whole is the person's. No question on an agent's screen either, which may be a permission prompt. Measured on 60 new questions of that kind: none is taken (`brain/testing/smallScore.ts`). Of 1,007 past calls of one person Auto takes 15 in
   100, right in 84 of 100 of them; with a long list of words in the model's place it was 12, and with both 5.
5. Not more than three in a row to one agent with no word of the person's own to it in between: then it is brought to them.

Never while they talk with Chief, and only by the computer that thinks (`decide/auto.ts`). In the seconds that one is weighed it waits for nobody, so the
light does not go on for what Chief takes. One whose agent does not take it is theirs, and is not sent again by itself.

It goes to an agent in Harness that rests with an empty box, or not at all: held for later it came right behind what the person had typed there themselves.
Where it does not go, the decision is brought to them.

The agent gets the option in full, whose answer it is and who gave it: "Topics. My answer to "Topics, or dates?", given for me by Chief." So no reader of
old sessions takes it for the person's own words (`listen/authors.ts`).

They hear of it in the next talk (`decide/took.ts`, `brain/talk/tooks.ts`), whoever begins it, once and in one breath, before what waits or behind the first
thing they ask: "I took two for you: Site goes with topics, and Docs keeps the short title." More than three are a number: "I took seven for you, all as
your agents proposed." No talk is begun for that. "What did you decide?" has them, the newest first, three at a time. "No, dates" to one of them goes to
its agent as their own answer, which stands over what Chief gave; a bare no is said back first.

A decision that Auto took has `call`, `how: 'auto'`. Nothing learns from it and no score counts it. What they change it to is learned like any other, with
`how: 'said'`.

## How it builds itself

```
their computers                     the computer that thinks                                the card
old sessions, Claude Code and  ->   read into decisions   ->  decisions.jsonl  -- PUT /v1/calls -->  train, hold against recalling
Codex, newest first                 (Qwen4, one word                ^                                          |
                                    at a time)                       |                                          v
what they answer each day  --------------------------------------> guessed before they answer  <-- one letter -- their own model
```

1. **Collect** (`decide/collect.ts`, on each computer of theirs). Every session of Claude Code and Codex that lies on it, in Harness or from before,
   in every account's folder: what an agent ended with, what the person then wrote themselves, and what they chose on an agent's own form. Whatever a
   program, a schedule or another agent wrote is left out, and all that was typed on that computer while a guest held control of any agent there, by
   Share's own history (where that cannot be read, all of the last 30 days, which is as long as it keeps one). Keys and logins go at reading, before
   anything is kept or sent (`listen/redact.ts`).
2. **Read** (`decide/read.ts`). One word of the model for each of: did the person write that, does it settle something. Where it does: the question and
   its options, written from what stood there before they answered; then which option that was, and whether their words really say so, left out where
   it is not sure; then which one the agent itself proposed. On 16,125 answers of one person that made 2,439 decisions.
   Each keeps how sure the last word was (`read`, 0 to 1; 1 for a form): where it was at least 0.95 a model of theirs had 85 in 100 right, and below 0.8
   it had 57, so what is held against the unsure ones says little.
3. **When.** With learning on, it starts with the newest answers across their computers (`decide/past.ts`), and stops at 1,000 decisions or 10,000
   answers. It begins where Chief's own record of them does, as it saw what they decided since. Claude Code deletes a session after 30 days, so of
   somebody new there is a month of it, and all of Codex. Four at once while nobody talks and the model is as quick as ever, none while it is slow. A restart goes on where it was, and so does another
   computer that takes the thinking over. A computer that is off, or that has no page to give, is waited for, a week at most, and
   holds up none of the others.
4. **Train** (`decide/trainer.ts` says when, `training/` does it). First with 300 decisions, or with 100 where there are no more to be had; again with
   half as many more; then every night, at three, with 20 new ones or more. The newest two fifths judge it: used where it had more of them right than
   recalling, and than what needs no model. The one that is used is then trained on all of them, as what it knows goes stale: of one person's clearest
   calls it had 90 in 100 right in the week after it learned, 86 in the next, 83 after that.
5. **The bar for Auto** is found on the calls that judged it, among those Auto could ever take (its pick is the agent's own, nothing in it is final) and
   whose reading is sure: from the surest down, as far as nine in ten were right, over 50 at least. Else there is none, and Auto takes nothing.
6. **Use** (`decide/own.ts`). With learning on, Chief asks the personal model as each decision opens, before they answer.

What Auto would have taken of 1,007 calls of one person that the model had never seen, each period by the bar of the other: 45 in 100. Where the reading
was sure, 144 of 158 and 114 of 128 of these were their call, 91 and 89 in 100; with the unsure ones counted too, 372 of 452, 82 in 100.

## The pick

Each decision has one (`pick`), written down before the person answers, so that each is also a test of it. It is never asked of a look, and no look sees it.

- **Their own model** (`decide/own.ts`), when learning is on, is asked in the words it was trained on, for one letter, once for each order of the options and all at once; the
  mean of the logs is the pick. It has five seconds, and nobody waits for it. On 678 calls of one person that nothing had been chosen by it had 543
  right, and recalling 521 (44 to 22, p 0.009).
- **Recalling** (`decide/recall.ts`), from the first day, and wherever their own model is not there, not trained yet or slow: Chief's own model, asked the
  same with the 16 past calls most like it beside the question, of the same kind first and then by the words they share, each with what they chose and
  said. Its pick is kept beside the other's (`recalled`), which tells every day which of the two is right more often.
- **What the agent itself proposes** is the first fact in both, before all others, as it says more than any other: who goes by it alone has 513 of the 678
  right. It is asked by itself (`decide/proposes.ts`): one word, and where that is not sure two thoughts with the options in opposite orders.
- Its why is a call of its own after that, which is shown no past call. A pick of their own model has none: asked why, Chief says that it goes by what
  they chose before.

## The card, over HTTP

`training/serve.py`. `Authorization: Bearer <their key>`: 32 bytes made by chance, once for each person (`decide/key.ts`), so that nobody types one. It is
a line of `settings.jsonl`, which only their own computers share: each of them has the same, and of two that were made before two computers met the
earlier one stands. The relay key says nothing of whose model it is, as several people may have the same. The first `PUT` with a new key makes that
person. Its address is `<relay>/own`, with the relay key as `xi-api-key`, unless the key file gives `own.url`.
Setting `own: null` disables that server only. Use `harness chief history off` to stop reading old sessions too.

| | |
|---|---|
| `PUT /v1/calls` | `{"zone":"Europe/Paris","calls":[…]}`: every line of their decisions, whole each time, 10 MB at most, only the fields that `training/dataset.py` names, and `final` where something in it cannot be taken back. 202 with the state, and it learns; the same again changes nothing. 400 no calls or no such zone, 401 no such key, 507 no room for one more person. |
| `GET /v1/state` | `{"ready":true,"learning":false,"at":"…","calls":1000,"newest":"…","right":331,"of":400,"recalled":318,"alone":{"sure":0.66,"share":0.44,"right":0.91}}`, with `"failed":true` where the last night learned nothing: it is tried again the next night, not before. `at` when it last learned, from how many `calls`, the `newest` of them made then; `alone` is the bar for Auto, null where there is none. |
| `POST /v1/chat/completions` | one letter with its chances, and `alone`: the bar's `sure`, or null. 404 where there is none in use. |

One learns at a time, on the second card where there is one; the first one answers meanwhile. Their decisions are gone from there as the learning ends;
what stays is the adapter and numbers. Chief records that an upload was accepted. The server reports the current model state.

## On the cable, and between the processes

- `chief.list` also has `"mode":"advice"|"auto"|"ask"`, in each of its frames. A Pro that is told none, or one it does not know, shows no word there.
- Each row may have `pick`: the option's own words, 40 letters at most, cut at a word. The Pro shows it behind the agent's name in the light's blue,
  cut between two words where the row has no room for it. None in Ask, and none where there is no pick yet: one that comes later sends the list again.
- `chief.control {op:"mode", mode:"auto"}` as they tap: the mode they went to, not "the next", so that two that cross do no harm. The Pro shows it at
  once, and the picks go with a tap to Ask. What the next `chief.list` says stands, but for 3 s after a tap only the mode they tapped is taken from one: a
  list that was on its way still has the old one. Two taps within 0.35 s are one, so that nobody who taps twice by habit comes past a mode unseen.
- `chiefList` to the devices process has `mode` too, and the tap comes to Chief as every touch does.
- `reader.past(machine, {before, limit})` gives a page of `PastAnswer`, the newest first over all of that computer's sessions and strictly older than
  `before`, `{answers, more}`: what came at one moment stays together, and a page is shorter than `limit` where they are long. Null while that computer
  is out of reach, or still reads: at the first page it goes through all that was written since. It reads a sixth of a core and not while they talk.
- Chief asks the devices of its computer for it (`chiefPast`), and these ask the other computer's, in the request their notices take, `notice_post` with
  `{"chief":{"past":{"before":"<ISO>","limit":200}}}`, sealed (`decide/pages.ts`). Nothing of it is stored on the way: that computer's devices keep in
  memory, for an hour after the last page, their words of each answer and where in its file the agent's stand.

## Design: what is stored

| Record | Made | Size | Removed |
|---|---|---|---|
| `settings.jsonl`: a line `mode` each time it is changed; the newest stands, on every computer of theirs | as they change it | 60 bytes | kept |
| `settings.jsonl`: the latest `history` choice, `trained: true` after an accepted upload, and `own`, the first key made for their model. Only the key goes to the learning server | on change, once for the key and upload mark | about 100 bytes each | kept |
| `decisions.jsonl`: with those that were read out of old sessions, `imported`, 1,000 at most | once | 1.5 KB each | with the rest of it |
| `past.json`: how far back each computer is read, and how many answers were | as it goes | 1 KB | kept: it says that it is done |
| on the card, `people/<digest of their key>/`: the calls while it learns; the adapter, `runs.jsonl` | each night | 5 MB; 200 MB | the calls as the learning ends; an older adapter with the next |
