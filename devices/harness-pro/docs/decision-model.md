# The personal decision model

One model for each person, which learns what they would choose. It builds itself out of what they have told their agents so far, learns again every
night, and Chief advises or decides with it. Three places are this part's and nobody else's: `cli/src/chief/decide/` (on their computers),
`devices/harness-pro/training/` (on the GPU servers), and between the two `backend/src/routes/chiefDecide.ts` with `backend/src/lib/decideServer.ts`.
Chief around it: [chief.md](chief.md).

## Three modes

At the top right of DECISIONS stands the mode, one word. A tap goes to the next: **Advice**, then **Auto**, then **Ask**, then Advice again. Everybody
begins with Advice; who has come to trust it goes to Auto.

| | What waits for them | What they hear | A bare "yes" |
|---|---|---|---|
| **Advice** | every decision | the question, and what Chief would do: "Site is ready. Open it now, or on Monday? I'd say Monday." | takes the advice |
| **Auto** | what is no small thing, and what Chief would not do as its agent proposes | that one, as in Advice | takes the advice |
| **Ask** | every decision | the question alone | as the question says |

- One mode for the person, on every computer and Pro of theirs, from the moment it is changed. By voice as well: "go to auto", "just ask me", "give me
  your advice", "which mode are you in?", in both languages, by code. Where others are about, Chief changes the mode only when the judge says
  the words were for Chief. Without a verdict Chief stays silent and keeps the current mode. A question about which mode is active is answered as before.
- **Advice** is one short sentence behind the question, never before it, and its reason only where there is one of a few words. Where the pick is not
  there yet, the question goes without. "Why?" has the reason, as today.
- Where the advice is the question's "no", it is said as what is done ("I'd keep it."), and as the answer goes they hear which one went ("Keeping it.").
- What may be to either is said back, and nothing goes: a "no" where Chief would not do it either, "do it" where it would not, "yes, but only for the
  team", and a bare yes to what cannot be taken back where the question itself would have had the other, whichever of the two that is ("Delete them? I'd keep them."). "You decide", "me too" and "good call" are
  yeses to the advice (`understood` in `brain/heard.ts`, `decide/yesTo.ts`).
- It counts where they heard it, and as long as the question stands, also at another computer. Cut off before it, their yes is to the question alone.
- Their own words stand over it and go as they are. The agent is told what Chief had said, so that "until Friday" can be read.
- The row on the Pro and the voice have the same pick (`decide/advice.ts` `pickOf`): their own model's, else the one made with their past calls, else, after
  20 seconds, the look's.
- In Ask they still get Chief's view when they ask for it.

### What Auto decides

All of these, else it is brought as in Advice. Code holds them, right before the words go:

1. The mode is Auto now, the decision is open, nobody has answered, and its agent still waits for it.
2. Its agent proposes one of the options, and Chief's pick is that one, whoever picked: their own model where there is one, else recalling, else the look. Chief says
   yes for them where they would; where it thinks they would not, it asks. Nothing goes before the last of these has picked: recalling is there first, and their own
   model may take another up to five seconds later (`isPicking` in `brain/better.ts`).
3. Whoever picked does not find it likelier that they want none of the options (`other: true` on the decision).
4. It is a small thing that can be made the other way tomorrow (`decide/final.ts`). Not by its kind (`FINAL_KINDS`), nor by a plain word for deleting, paying,
   sending, publishing or letting in, in the question or in any option. And the model says one word on top, "free" or "ask": it holds back what no list of words
   knows ("Say yes to the landlord?") and what only the person can answer or do ("Clap once now?"). Many questions name nothing themselves ("Go on?", "Which
   way?"): the model has all that the agent wrote, as one step of thirty may be the grave one, and the plain words count there too. A message too long to be kept
   whole is the person's. No question on an agent's screen either, which may be a permission prompt. Measured on 60 new questions of that kind: none is taken (`brain/testing/smallScore.ts`).
   And what would be read back to them at a yes of their own (`brain/effect.ts`: it cannot be taken back, something protects less after it, or its agent cannot see what it asks) is theirs, too,
   as is one of which nobody can say that in time.
5. Not more than three in a row to one agent with no word of the person's own to it in between: then it is brought to them.

How sure the pick is counts for nothing. Of 1,607 calls of one person that their model had not seen
([training/README.md](../training/README.md#what-auto-takes)):

| Auto takes | of all | just what they said | first wanted to see or change a part | they minded |
|---|---|---|---|---|
| what it is as sure of as nine in ten | 1 in 100 | 0.84 | 0.11 | 0.05 |
| what it is as sure of as three in four | 12 in 100 | 0.75 | 0.05 | 0.18 |
| every small one that its agent proposes, unless the pick is something else | 26 in 100 | 0.63 | 0.12 | 0.19 |

A bar does not find the ones they mind, it only makes everything fewer: with one of nine in ten nobody would notice that Auto is on. So it goes on with what is small,
which can be made the other way tomorrow, and stops at what is not.

Never while they talk with Chief, and only by the computer that thinks (`decide/auto.ts`). And what the agent asks that they are talking with themselves (the one they
wrote to last, while they have been here since) is theirs for ten minutes: half of their own answers there come within 22 s, 99 in 100 by then. Once they turn to another
agent or go away, Chief takes it. In the seconds that one is weighed it waits for nobody, so the
light does not go on for what Chief takes. One whose agent does not take it is theirs, and is not sent again by itself.

It goes to an agent in Harness that rests with an empty box, or not at all: held for later it came right behind what the person had typed there themselves. Their own words on the way to it count as said, though its screen still reads at rest.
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
their computers                     the computer that thinks                                their GPU server
old sessions, Claude Code and  ->   read into decisions   ->  decisions.jsonl  -- by their sign-in -->  train, hold against recalling
Codex, newest first                 (Qwen4, one word                ^                                          |
                                    at a time)                       |                                          v
what Chief brings them     --------------------------------------> guessed before they answer  <-- one letter -- their own model
what they type each day    ->   read minutes later, with the talk before it ->  decisions.jsonl
```

1. **Collect** (`decide/collect.ts`, on each computer of theirs). Every session of Claude Code and Codex that lies on it, in Harness or from before,
   in every account's folder: what an agent ended with, what the person then wrote themselves, and what they chose on an agent's own form. Whatever a
   program, a schedule or another agent wrote is left out, and all that was typed on that computer while a guest held control of any agent there, by
   Share's own history (where that cannot be read, all of the last 30 days, which is as long as it keeps one). Keys and logins go at reading, before
   anything is kept or sent (`listen/redact.ts`).
2. **Read** (`decide/read.ts`). One word of the model for each of: did the person write that, does it settle something. Where it does: the question and
   its options, written from what stood there before they answered; then which option that was, and whether their words really say so; then which one
   the agent itself proposed. Where they took none of the options for sure, it is written down what they want in place of them (`past-own`), and whether the agent
   could have gone ahead with what it proposed: then that is their call, and else it is a decision with no option, **a way of their own** (`call: null`). The same
   last word says whether their words really say so, and where that is not sure it is left out. A form of the agent's that was answered with one of its options is
   taken as it stands, and one that was answered in other words is read the same way.
   Of 16,125 answers of one person 6,493 settle something, and 2,439 of these took an option. All others were thrown away until 2026-12-31, and so were 6 of
   29 decisions that Chief had brought itself, and 25 of 105 forms. A person read 40 that went as "fine" with the proposal: 27 had gone along with it, 8 said
   nothing of it, 5 were against it; and 38 that did not: 26 were against it, 10 said nothing, 2 had gone along.
   Each keeps how sure the last word was (`read`, 0 to 1; 1 for a form): where it was at least 0.95 a model of theirs had 85 in 100 right, and below 0.8
   it had 57, so what is held against the unsure ones says little.
   Where more of what they answered makes a decision than before (`LOOK` in `read.ts`), all of it is looked at once more, and what is there stays.
3. **When.** It begins with Chief, by itself, the newest first over all their computers (`decide/past.ts`), and ends when each has
   said that there is nothing older. It begins where Chief's own record of them does. Claude Code deletes a session after
   30 days, so of somebody new there is a month of it, and all of Codex. Four at once while nobody talks and the model is as quick as ever, none while it is
   slow. A restart goes on where it was, and so does another computer that takes the thinking over. A computer that is off, or that has no page to give, is waited for, a week at most, and
   holds up none of the others.
   And Chief goes on: what they type to an agent is read five minutes later, out of Chief's own record of every agent on every computer. They write while the agent works, so its
   latest line is mostly not what they answer. One thought sees the end of the talk, eight messages of the agent's and what they wrote in between, and says which of these their words decide something
   of, if any (`past-speaks`); it copies the part that they speak to, and the question is written about that, in the agent's words alone. A second thought sees the same talk and that question, and
   says which option they took, that they want it in a way of their own, or that they answer something beside it, and then there is no decision (`past-answers`). Of 284 messages of one person 84
   became one, 73 of them right, 4 wrong and 7 that nobody could tell. With single words in the place of the second thought it was 76, 58 and 14; read as an answer to the latest line, not even four in
   ten of what it gave were right (2027-01-01). When this way of reading changes, what came of the one before is taken back and all since then is read once more (`TYPED_PASS` in `read.ts`).
   Most of what they decide there it never opens, as they had answered before a look was through. What it opened itself, or gave
   the agent for them, is passed over, and one that came both ways is one call, its own (`known`): of the same agent, and to the same message or in the same words within half an hour.
   One round takes 21 ms beside a record of 40,000 messages, and nothing runs while nobody types. Whoever had Chief before has the days since then read at the first start.
4. **Train** (`decide/trainer.ts` says when, `training/` does it). From every decision there is: none is too old, or one too many. First with 300, or with
   100 where there are no more to be had; again by day each time there are half as many more than Chief knew then, however many that is; and every night, at
   three, with 20 new ones or more. The newest two fifths of those that they made without having heard Chief's pick judge it, a thousand at most, and all
   that is older teaches it. What they decided in a way of their own is learned from and held out like the rest, but which way is used is judged by those with an
   option alone, as no pick can be right about the others: used where it had more of them right than
   recalling. The one that is used is then trained on all of them, as what it knows goes stale: of one person's clearest
   calls it had 90 in 100 right in the week after it learned, 86 in the next, 83 after that.
5. **What they decided after they heard Chief's pick** (`afterView`) is learned from, and judges nobody. In Advice, where everybody begins,
   that is nearly every decision, so without these their model would stop learning the day they get it, and who heard the pick and chose otherwise says most of
   all. But they mostly go along with it, and a model that was judged by these would be right by its own word. Each night says how it did with them as well,
   `"seen": {"of": 120, "right": 101}` in `runs.jsonl`: how far above `right` of the others that is shows how far a pick sways them. Who only read the pick on the Pro's row is not marked, so these stand among the others. The one number that is to rise stands beside it, `"against": {"of": 154, "right": 39}`: of the calls where they
   chose otherwise than the agent proposed, how many it saw coming. Whoever only goes along has none of these.
6. **Use** (`decide/own.ts`). Asked for each decision as it opens, before they answer, so each one is also its test.

## The pick

Each decision has one (`pick`), written down before the person answers, so that each is also a test of it. It is never asked of a look, and no look sees it. All of
it goes on while they talk with Chief: what the agent proposes, both picks and the why.

Behind the options stands one more in all that a model is shown, always the last, and it turns through the orders with the others: "None of these: something of their
own". It is in no decision, is never picked and never shown to the person. How sure the pick is, is its share of all of them: where they will most likely go a way of
their own, Auto brings it to them (`other`). What is picked among the options is right in 397 of 507 and 403 of 500. A question has 25 options at most.

- **Their own model** (`decide/own.ts`) is asked in the words it was trained on, for one letter, once for each order of the options and all at once; the
  likeliest option by the mean of the logs is the pick. In front of the question stands what they decided before, as in recalling, though it was not taught with that:
  of 318 calls it had 248 right so and 242 without, and it saw 20 of the 64 where they chose otherwise than the agent, and 9 without. It has five seconds, and nobody waits
  for it. On 678 calls of one person that nothing had been chosen by it had 543 right, asked without them, and recalling 521 (44 to 22, p 0.009).
- **Recalling** (`decide/recall.ts`), from the first day, and wherever their own model is not there, not trained yet or slow: Chief's own model, asked the
  same with the 12 past calls most like it beside the question, of the same kind first and then by the words they share, and the last five of the same six hours: each a line
  with what its agent proposed, what they took and what they said (`beside`). Its pick is kept beside the other's (`recalled`), which tells every day which of the two is right more often.
- **What the agent itself proposes** is the first fact in both, before all others, as it says more than any other: who goes by it alone has 513 of the 678
  right. It is asked by itself (`decide/proposes.ts`): one word, and where that is not sure two thoughts with the options in opposite orders.
- Its why is a call of its own after that, which is shown no past call. A pick of their own model has none: asked why, Chief says that it goes by what
  they chose before.

## Where it learns: any number of GPU servers

Each person's model is on one GPU server. Their computers reach it through the Harness server, with the sign-in they have anyway: there is no key or address
to hand out, and nobody does anything.

```
their computers  -- signed in -->  the Harness server  <-- "is there work?", signed --  gpu-1, gpu-2, ...
```

**What a computer asks** (`cli/src/chief/model.ts`, `backend/src/routes/chiefDecide.ts`). What is sent is JSON, packed (`application/gzip`), and names nobody:
whose model it is comes from the sign-in alone.

| | |
|---|---|
| `GET /api/chief/decide/state` | `{"ready":true,"learning":false,"at":"…","calls":1000,"knew":1040,"newest":"…","right":331,"of":400,"recalled":318}`, with `"failed":true` where the last night learned nothing: it is tried again the next night, not before. `at` when it last learned, from how many `calls`, the `newest` of them made then, and how many Chief `knew` as it sent them: some are set aside there, such as an answer that was given again, so half as many more is held against that number. A GPU server that does not say it is older, and then what Chief itself last sent counts, where that is more. While it learns, `since` when that came there. Of somebody without a model: `ready` and `learning` false, and no GPU server is asked. |
| `PUT /api/chief/decide/calls` | `{"zone":"Europe/Paris","knew":1040,"calls":[…]}`: every line of their decisions, whole each time, 64 MB at most and 8 MB packed, some 25,000 decisions; above it the newest go. 100,000 lines at most, as one that was reworded has several. Only the fields that `training/dataset.py` names. 202 with the state, and it learns; the same again changes nothing. 400 no calls or no such zone, 507 no room for one more person. |
| `POST /api/chief/decide/pick` | `{"asked":[[{"role":"user","content":"…"}],…]}`, a question once for each order of its options: `{"letters":[[26 numbers],…]}`, for each order how likely each letter is, as logs. 26 orders at most, 17,000 letters in one and 60,000 in all, where what stands before the question is the same in every order and counts once. One question at a time for each person: 503 for a second. 409 where no model of theirs is in use. |
| `DELETE /api/chief/decide/forget` | nothing. 200 once every GPU server of the list has forgotten them or is owed it: one that is away, or does not say that it is done, is told as it next asks for work, for thirty days. 503 where that could not be kept either: Chief asks again until it is done. |

Where their GPU server is away it is 503, and the pick by past calls stands. An account may ask 600, 12, 300 and 12 times an hour, and have 4, 1, 2 and 1 on
their way at once. Two people's calls are passed on at once, over all pods: whoever comes then hears 429, and Chief sends them again after five to ten minutes, for as long as it takes. All of it is counted before a
body is read, and one that has not come whole within 30 seconds ends its connection.

**How a GPU server gets its work** (`training/serve.py`, `backend/src/lib/decideServer.ts`). It has no address and no open port. It asks the Harness server,
in four requests that wait there for up to 25 seconds, and says each time for how many more people it has room. Each request is signed with a key that was
made on that server and never leaves it, holds for a minute and counts once. Work goes to one of the four, and the others wait on for what comes next. The Harness server has the public halves, in `CHIEF_DECIDE_SERVERS`. A person
is 32 letters of a digest of their account there, so the server cannot tell who anybody is.

**Which one a person is on.** The one with the most room as their first calls came (`User.decideServer`). It stays theirs. Is it away for less than a day,
its people have the pick by past calls until it is back. Is it gone for longer, or taken out of the list, they have none, so the next start or night of their
Chief sends all calls again, and another server learns them. Nothing has to be moved, as all it learns from is on their own computers.

**More GPUs, for more people.** One card more in a machine that serves already: `systemctl restart chief-decide` there, and that is all. The first card
answers, and each of the others learns for one person at a time: first who never had a night, then whose last one is longest ago. One machine more, with two cards
of 24 GB or one of 48:

1. On it, as root, `training/setup.sh`, then `training/service.sh gpu-2`. That makes its key, has it run from now on and after each start, and prints one line.
2. That line goes behind the others in `CHIEF_DECIDE_SERVERS`, and the backend is released. New people go to it, as it has the most room.

Each card that learns has twenty hours a day for nights, and each person counts with the minutes of their last one, half an hour at least and two hours at most: room
for 40 people on a card, and for fewer as their nights grow longer. One more card, or one more server, is all there is to do for more people. `chief_decide_room` falls to 0 on every server before anybody is refused.

Their decisions are gone from there as the learning ends; what stays is the adapter, and numbers. Chief keeps nothing of its own about it: what the server
says is where it stands. So it also sees whether what was learned is from before they had everything forgotten ([chief.md](chief.md#forgetting)), and has it
forgotten there first. Where a person set Think to a model of their own ([chief.md](chief.md#your-own-model)), nothing of theirs goes to a GPU server of
ours: they have the pick by past calls, made by their own model.

## On the cable, and between the processes

- `chief.list` also has `"mode":"advice"|"auto"|"ask"`, in each of its frames. A Pro that is told none, or one it does not know, shows no word there.
- Each row may have `pick`: the option's own words, 56 letters at most, cut at a word; of an idea of Chief's own the first words of what its agent would
  be told. The Pro shows it under the topic, after the word "Advice:", in a
  soft light blue and on two lines, cut between two words where the card has no room for it. None in Ask, and none where there is no pick yet: one that comes later sends the list again.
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
| `decisions.jsonl`: with those that were read out of old sessions and out of what they type, `imported`, all there are; of the latter `message` is the agent's that they answered | once, and then some minutes after each | 1.5 KB each | with the rest of it |
| `past.json`: how far back each computer is read, and how many answers were; of what they type since, from when on it is read (`from`) and the number of the last message to each agent that is done (`typed`), no word of theirs | as it goes | 1 KB, and 50 bytes an agent | kept: it says that it is done. The mark of an agent that is gone as the next is written, once every computer is within reach |
| in the backend's database, `User.decideServer`: the name of the GPU server that has their model | as it takes their first calls | 10 bytes | with the account; replaced where that server is gone |
| in the backend's Redis, `chief-decide:owed:<server>`: whom that GPU server has still to forget, by the digest of their account | as somebody is forgotten while it is away | 32 bytes each | as it next asks for work; after 30 days, when it has forgotten them by itself |
| in the backend's Redis: when each GPU server was last heard of and its room; the words that a signature used; which piece of work was taken | each time it asks for work, every 25 s | 60 bytes | after a day; after two minutes; after one |
| on their GPU server, `people/<digest of their account>/`: the calls while it learns; the adapter, `runs.jsonl` | each night, and by day with half as many more | 5 MB, 64 at most; 160 MB | the calls as the learning ends, or as the server next starts; an older adapter with the next; all of it as they have Chief forget, with the account, or after 30 days in which their Chief asked nothing; where no model came of it, 14 days after anything in their folder last changed |

What passes the Harness server, the calls and the questions, is in its memory and in Redis' as it passes, and in no log, measure or record.

## Design (docs/feature-design-rules.md)

1. **Growth.** The table above. A GPU server takes nobody new without 0.5 GB free for them beside 5 GB, and no more people than its learning cards have time for, twenty hours a day each.
2. **Concurrency.** Each card learns for one person at a time, and a second `PUT` meanwhile is learned next. Work is told again until it is answered (after 0.4 s,
   then twice as long each time, while no request waits; 3 s after one took it), under one id, and a server does each id once. Once whoever asked is answered or
   gone it is told no more. Two computers that send first calls at once may land on two servers: the later one stands, and the other forgets them after 30 days.
3. **Read cost.** A pick is one request: some 5 KB up packed, 1 KB down, 0.7 s. The state is under 1 KB, asked at a start, each night, and every ten minutes while it
   learns. The calls go once a night, and by day each time there are half as many more: 110 KB packed for 1.8 MB of one person's file, 906 KB for 5 MB. Each person's
   night begins at a minute of its own between three and four.
4. **Scale.** 2,439 calls take one card 28 minutes, so it learns some 40 such nights in its twenty hours, and most people have fewer. A night has two hours and a minute more for every 40 calls, eight hours at most. At ten times the people there are
   ten times the cards: no two servers share anything, and none knows of another. `chief_decide_room` warns first, then `chief_decide_seconds{outcome="late"}`.
5. **Compatibility.** No release has any of it. A computer that is older asks nothing. A backend that is older answers 404, and the pick by past calls stands.
   The new field is optional, and `UserService.toPublic` leaves it out.
6. **Migration and rollback.** None to migrate. Backend first, then the GPU servers, then their computers: each may then send what the next one takes. Back: a backend of before ignores the field, and all
   goes on by past calls.
7. **Audience.** The account of the sign-in, on all four routes; no request can name another, and Chief sends nothing where somebody else has signed in since it
   started. A GPU server opens the folder of the person that the Harness
   server names, and nothing else reads there.
8. **Identity.** A computer acts as its person's sign-in, and a GPU server as itself, by its key. Without either it is 401.
9. **Failure.** Nobody is told and nobody waits: the pick by past calls stands. What one person sends, or has there, however it looks, is no trouble of another's:
   what is read of it and how long the card is at it are bounded, a folder that is damaged is passed over, and a night that is cut off is begun again
   once. `chief_decide_seconds` counts each way it can fail, a person who finds no server is an error in the log, and their Chief tries again after ten
   minutes, then after twice as long each time, two hours at most.
10. **Platforms.** On their computers it is the same on all. A GPU server is Linux with two NVIDIA cards of 24 GB, or one of 48.
