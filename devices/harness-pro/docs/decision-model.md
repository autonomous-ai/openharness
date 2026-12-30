# The personal decision model

One model for each person, which learns what they would choose. It builds itself out of what they have told their agents so far, learns again every
night, and Chief advises or decides with it. Two folders are this part's and nobody else's: `cli/src/chief/decide/` (on their computers) and
`devices/harness-pro/training/` (on the card). Chief around it: [chief.md](chief.md).

## Three modes

At the top right of DECISIONS stands the mode, one word. A tap goes to the next: **Advice**, then **Auto**, then **Ask**, then Advice again. Everybody
begins with Advice; who has come to trust it goes to Auto.

| | What waits for them | What they hear | A bare "yes" |
|---|---|---|---|
| **Advice** | every decision | the question, and what Chief would do: "Site is ready. Open it now, or on Monday? I'd say Monday." | takes the advice |
| **Auto** | only what Chief is not sure of, or may not decide | that one, as in Advice | takes the advice |
| **Ask** | every decision | the question alone | as the question says |

- One mode for the person, on every computer and Pro of theirs, from the moment it is changed. By voice as well: "go to auto", "just ask me", "give me
  your advice", "which mode are you in?", in both languages, by code.
- **Advice** is one short sentence behind the question, never before it, and its reason only where there is one of a few words. Where the pick is not
  there yet, the question goes without. "Why?" has the reason, as today.
- Where the advice is the question's "no", it is said as what is done ("I'd keep it."), and as the answer goes they hear which one went ("Keeping it.").
- In Ask they still get Chief's view when they ask for it.

### What Auto decides

All of these, else it is brought as in Advice. Code holds them, right before the words go:

1. The mode is Auto now, the decision is open, nobody has answered, and its agent still waits for it.
2. Their own model picked (`by: 'own'`), at least as sure as `auto.sure` of the night that made it: from there up it had nine in ten right of the
   decisions it had never seen.
3. Its pick is what the agent itself proposes. Chief says yes for them where they would; where it thinks they would not, it asks.
4. Nothing that cannot be taken back: no kind of `FINAL_KINDS`, and no option or question with a word of `FINAL` (`brain/heard.ts`): deletes, payments,
   publishing, what goes out to people, access. No permission prompt of an agent either.
5. Not more than three in a row to one agent with no word of the person's own to it in between: then it is brought to them.

The agent gets the option in full, whose answer it is and who gave it: "Open it on Monday. My answer to "Open it now, or on Monday?", given for me by
Chief." So no reader of old sessions takes it for the person's own words (`listen/authors.ts`).

They hear of it in the next talk, whoever begins it, first and in one breath: "I took two for you: site opens on Monday, docs keeps the short title."
More than three are a number: "I took seven for you, all as your agents proposed." No talk is begun for that. "What did you decide?" has them, the newest
first, three at a time; "no, open it now" to one of them goes to its agent as a change of mind.

A decision that Auto took has `call`, `how: 'auto'`. Nothing learns from it and no score counts it. What they change it to is learned like any other.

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
   program, a schedule or another agent wrote is left out. Keys and logins go at reading, before anything is kept or sent (`listen/redact.ts`).
2. **Read** (`decide/read.ts`). One word of the model for each of: did the person write that, does it settle something. Where it does: the question and
   its options, written from what stood there before they answered; then which option that was, and whether their words really say so, read twice where
   it is unsure; then which one the agent itself proposed. On 16,125 answers of one person that made 2,439 decisions.
3. **When.** It begins with Chief, by itself, the newest first, and stops at 1,000 decisions: six hundred to learn from give what more do, and four
   hundred to hold it against. Four at once while nobody talks and the model is quick; one word of the person's stops it. A restart goes on where it was.
4. **Train** (`training/`). As the reading is over, and each night after that with 20 new calls or more. Used where it was right more often than
   recalling on calls neither had seen. Then `auto.sure` is found, on the newest 200, which the model that is used has not seen.
5. **Use** (`decide/own.ts`). Asked for each decision as it opens, before they answer, so each one is also its test.

Until there is a model, or where it does not answer, Chief picks with their nearest past calls beside the question (`decide/recall.ts`).

## The card, over HTTP

`training/serve.py`. `Authorization: Bearer <their key>`: 32 bytes made from their relay key (`HMAC-SHA256(relay key, "chief own model")`, base64url), so
each of their computers has the same and nobody types one. The first `PUT` with a new key makes that person. Its address is `<relay>/own`, or `own.url` in
the key file.

| | |
|---|---|
| `PUT /v1/calls` | their decisions, one a line, whole each time, 10 MB at most, only the fields that `training/dataset.py` names. 202, and it learns. The same again: 200, and nothing is done. |
| `GET /v1/state` | `{"state":"none"\|"learning"\|"ready","calls":1000,"right":331,"of":400,"recalled":318,"auto":{"sure":0.93,"share":0.46,"right":0.93}}`. `auto` is null where nothing reaches nine in ten. |
| `POST /v1/chat/completions` | one letter, as today: 401 no such key, 409 none in use, 503 busy. |

One learns at a time, on the second card; the first one answers meanwhile. Their decisions are gone from there as the learning ends; what stays is
the adapter and numbers.

## On the cable, and between the processes

- `chief.list` also has `"mode":"advice"|"auto"|"ask"`, in each of its frames. A Pro that is told none, or one it does not know, shows no word there.
- Each row may have `pick`: the option's own words, 40 letters at most, cut at a word. The Pro shows it behind the agent's name in the light's blue,
  cut between two words where the row has no room for it. None in Ask, and none where there is no pick yet: one that comes later sends the list again.
- `chief.control {op:"mode", mode:"auto"}` as they tap: the mode they went to, not "the next", so that two that cross do no harm. The Pro shows it at
  once, and the picks go with a tap to Ask. What the next `chief.list` says stands, but for 3 s after a tap only the mode they tapped is taken from one: a
  list that was on its way still has the old one. Two taps within 0.35 s are one, so that nobody who taps twice by habit comes past a mode unseen.
- `chiefList` to the devices process has `mode` too, and the tap comes to Chief as every touch does.
- `reader.past(machine, {before, limit})` gives a page of `PastAnswer`, the newest session first, `{answers, more}`, null while that computer is out of
  reach: `{agent, machine, project, at, said, began, words, form?: {question, options: [{label, description}]}}`, `said` the last 2,500 letters.

## Design: what is stored

| Record | Made | Size | Removed |
|---|---|---|---|
| `settings.jsonl`: a line `mode` each time it is changed; the newest stands, on every computer of theirs | as they change it | 60 bytes | kept |
| `decisions.jsonl`: with those that were read out of old sessions, `imported`, 1,000 at most | once | 1.5 KB each | with the rest of it |
| `past.json`: how far back each computer is read | as it goes | 1 KB | kept: it says that it is done |
| `own.json`: what `GET /v1/state` said last, and up to which call it was sent | after each | 300 bytes | replaced |
| on the card, `people/<digest of their key>/`: the calls while it learns; the adapter, `runs.jsonl` | each night | 5 MB; 200 MB | the calls as the learning ends; an older adapter with the next |
