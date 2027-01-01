# LIVE: voice notes with your agents

The Pro has two ways to run a team. On the **light** the person trusts Chief: it reads everything, brings what matters and passes on what they say. On **LIVE** they are in command
themselves: each key is an agent, and they leave each other voice notes. Nobody waits on a line, and nobody talks back and forth. Chief around it: [chief.md](chief.md).

It takes the place of the open line, on which they talked with an agent turn by turn (30 and 31 December): an agent takes seconds for its first word, and a talk with such gaps is none.

## What it is like

1. **Press a key that is not green and talk.** The microphone is open for that agent, and its pane comes up on the computer. One note, as long as they like, with pauses of any length: nothing that is read
   of their words ends it.
2. **Press it again, and it goes** to that agent, word for word, as if typed. The key is at rest then. No microphone opens, nothing thinks, and nothing says that it was sent.
3. **What an agent has for them turns its key green**, without a sound. Nobody speaks here by itself.
4. **Press a green key, and it says what is new**, in one to three short sentences, in its own voice. Then the key is at rest, without the green. The next press records.
5. Every agent has a voice of its own, and keeps it.

| What ends a note | What they said |
|---|---|
| the same key, another key, a swipe to another screen | goes whole, however low they spoke. Another key begins what it does |
| a stroke up on the key, the side button | is thrown away: these two alone |
| 20 s with no word as near as theirs, counted from their last one, or from the press | goes up to that last word, where it was for that agent; with none nothing goes |
| ten minutes; another app that takes the microphone, as a call does; the cable pulled; Harness that ends | the same, and it ends in "…", so that the agent sees that the end is missing |

- A note goes to its agent once. One that broke off went as far as it was made out by then, and what is made out of it later goes nowhere.
- What is not the person's own doing never costs them a word. Chief's process away, or its model: the note records on, and the devices keep it until he is back.
- **Near** is a word in which somebody spoke at least half as loud as they mostly did in their last four notes that they ended themselves (one soft one, or one shout, changes nothing); before there was one, every voice counts.
- **Whose it was** is asked of the model only for a note that nobody ended, once (`brain/line/whose.ts`): a song, or a colleague, may be all that is in it. Under one half nothing goes, and
  nothing is said of it. With no answer in 2.5 s it goes. Of any other note no model is asked anything.
- Somebody spoke near for a second and a half, and no word was made out: the key turns green and says "I didn't get that. Say it once more?". A press by mistake is nothing.
- A press while a clip plays stops it, and they have heard it. On another key that one begins. What turns green while they record or listen is green at once, and changes nothing else.
- Whom a note is for is the key they pressed, always. No name in it changes that.
- Chief begins nothing while they are on LIVE and touched it or spoke in the last ten minutes. What waits stays on DECISIONS.

- **Hold a key for 0.6 s, and its agent is pinned** to the front; hold it again, and it is not. The key moves at once, under the finger, and as that leaves nothing more happens: a hold records
  nothing, plays nothing and sends nothing. While a note, a clip, Chief's words or a pet that sends is on, a press of any length is a press.

## How the keys stand

Pinned ones first, in the order in which they were pinned: a new one stands behind those before it, and turns green where it stands. Then green ones: who asks them something, then the newest. Then the
rest by when they last had to do with each: a note to it, something of its that they heard, or words they typed to it, on any of their computers. A note counts the moment it goes. Who only works, or only
asks at the computer, stands nowhere special (`brain/line/line.ts` `orders`).

The pins are the Pro's own (`pod_pin`): it keeps them over a start, and the computer hears nothing of them. Under an app's filter the pinned ones of that app stand first. An agent that is closed, or
whose computer is away, leaves no gap, and has its place again as it comes back. 32 are kept; then the oldest whose agent is not there makes room, and where all are there the Pro says "Unpin one first".
On a computer that knows no voice notes a hold is a press, and the keys stand as if none were pinned. The round dial has no pins.

## How it looks

A keypad: one dark plate, nine wells in it, and in each stands a dark keycap of clear crystal under one soft light from above and behind; more agents are a stroke further. Figure, name and ring are on
its face, and a figure throws a soft shadow there. A key is a figure and a name, and nothing else (approved on 2026-12-30, the crystal on 2026-12-31). The round dial's keys are discs of black
glass, and of green glass where they have something new; they come up again while a note or a clip is on, and all else here holds for them too.

- **Dark**: nothing for them. **Green**, the whole key, its cap and its sides, with a lamp under its foot: it has something for them. Green keys call twice every two seconds, all at once, and are
  never quite dark. Nothing else on LIVE has a colour but the blue light round a key whose pet listens, nothing is amber, and no key throws its light on the next.
- **The figure** works or stands still, as its agent does, and for nothing else: not for words that are on their way. An engine without a figure has its mark, which nods as it works: all marks
  on one and the same dark rounded square, and none of them a bright one, which would call as a green key does (the lead, 2026-12-30).
- **A press**: the key is all the way down in the same picture, and stays down while its note or its clip is on. A finger that goes on, to stroke or to swipe, lets it up and has pressed nothing.
- **A pinned key** has a white bar under its name. It goes down with the face, and away with the name while the key records or plays.
- **A stroke** moves the keys with the finger, and as it leaves they go on as fast as it was, slow down as by friction, and come to rest on a whole row: a stroke goes a row on, a quick flick up
  to six. A finger on them while they move holds them and presses none; 12 px before its place a key can be pressed. Past the first and the last row they give way by 14 px and come back.
  The line of apps does the same, and rests anywhere.
- **The plate lies over the keys.** As they move they go in under its edges, above and below, which throw a soft shadow on them; at rest there is none. The light of a green key that is out of
  sight comes out under the edge on its side, in its column, and calls with the others.
- **The key that records** is down, with no name and no figure. Its agent's own pet listens there (Claude, Codex, Muse and Fo have one), with blue light round the key's foot, and where the engine has none there is the
  ring, which moves with their voice. As the note goes with something said, by a press, another key, a swipe or its time, the pet sends their words: once, to its end (`ph_live_pet`). Then
  figure and name are back; nothing says "Sent". Of a note in which nothing was said, or that was thrown away, nothing is sent, and the key is as it was at once. Where its agent
  answers before the pet is through, the key is green, with its figure, right then.
- **The key that plays** is down and has the ring in its middle, with no name and no figure, and it moves with the agent's voice. Neither the pet nor the ring nor its glow reaches the key's edge.
- **A green key that they pressed** blinks no more and stays lit until its clip begins. Then its green goes, and only then its ring comes: never is there both. With no clip within 10 s
  it is at rest, and green where it still has something.
- **Keys that take other places** glide there, each straight and all at once: those that come up over those that go down, in their own shape, and under the edges of the plate. A finger
  presses none meanwhile. To a new pin whose place is out of sight the list goes with them, as far as it must; unpinning moves no list. Where more than twenty would be in sight at once they stand at their
  new places in one picture.
- **A name** has one row, or two, and ends without dots. One stands in the middle of the place of two, and over two the figure stands 3 px higher.
- An agent whose computer is away has no key. While the Pro itself has no computer all of them are dim and still, and the line above them is as dim.
- **At the top** stand All and then a word for each app they have agents in: Tim, and behind him the others in the order in which they got their first agent. A tap there shows the
  keys of that app alone, at once, and does nothing on the computer. All has every agent of Tim, on each of their computers, and those of other apps on the computer the Pro hangs on:
  what runs in other apps elsewhere this computer does not know. An app without an agent is not there, and with one app alone there is All and nothing else.

| Places, in px of the glass | |
|---|---|
| A key's place, all of it the finger's | 232 x 210, the first with its corner at 12, 78. They meet with no gap |
| The middle of a key's face | 116 from the left of its place, 88 from its top. What follows is from there |
| The figure | its feet at +12, at +9 over two rows, 64 to 84 high by engine, so that all are of one size to the eye |
| The name | Inter semibold 24, white, at least 4.5 to 1 on either colour, its rows 176 wide at most, the baseline of one at +49, of two at +33 and +59 |
| The bar of a pinned one | 48 x 5, round ends, white, its top at +68: 3 px under the lowest letters of two rows |
| The pet that listens or sends | its middle at -10, 124 x 124, Claude's 168 x 168: it is wide |
| The ring | its middle at -10, .36 of the large one: 127 x 119 at its widest |
| The apps | Inter semibold 25, from x 30, baseline 47, 38 apart. The chosen one white, the others 42 % of it |

| Movement, in ms. "Eased" is x²(3 - 2x) | |
|---|---|
| A press | down at once by 15 px, for 190 at least; let go, 60 at 8 px, then up. Figure and name go with the face |
| Green comes, goes | 120, 160, eased |
| A stroke, once the finger has left | to the next row 200 to 350; farther with the finger's speed, 3,000 px a second at the most, slowed evenly by 5,000 in each: six rows in 860. From 250 px a second it goes on to the next row and never back |
| The shadow of an edge | 14 px deep, two thirds of the light gone at the edge; whole once a key has gone 24 px under it |
| The light under an edge | 16 px deep, as wide as a key; it goes as the first 60 px of the key itself come into sight |
| To another place | 300, eased, whichever the way |
| The call, every 2000 | two pulses 440 apart: up in 80, full until 200, down until 440; the lamp between .22 and 1 |
| The ring comes, goes | 200, eased. Figure and name go in 140, and come back in the last 160 of it |
| A figure that hardly moves at work | nods by -4 to +3 px, eight steps of 66 |

A name breaks after a space, a hyphen, a dot, a slash or an underscore, where the longer of its two rows is as short as can be; a break that is at no space counts as 20 px more, so
"checkout-flow / redesign" wins over "checkout- / flow redesign". What two rows do not hold ends with the last whole word, and nothing is left hanging there. A single word that is wider than a
row breaks before a capital that follows a small letter, and else ends with its last whole letter.

The keys and their plate are pictures (`firmware/assets/live`, path-traced, with the panel's own grain in them), and the figures are cut from the firmware's pets on a computer
(`scripts/live_figures.c`), the marks from the logos in `.github/assets/engines`. `scripts/gen_live_art.py` packs all of it into 501 KB of the image. The Pro unpacks it into 5.4 MB of PSRAM while the light draws its first
(`main/pod/pod_key.c`), so there is no key that is half made: until then, 0.7 s, there is none. What lies on a cap is mixed with it as light is, not as numbers: a figure covers
it, its shadow takes a part of the light, and the ring adds its own. At rest nothing is drawn, and a key that calls draws nothing of its neighbours: each key takes a fixed number of
runs, empty ones where it shows nothing.

## What goes to an agent

What they said, and nothing else: no model writes a word of it, and nobody asks "shall I send it". Words the recognizer was not sure of go as they are.

An agent with a question on its screen gets a note as its answer where they had heard that question as they began it, a minute later too. One that opened since is said with the next press. Where it
takes one of its own answers alone, "the blue one" is that one, by code. A permission is never given by voice: the agent says once that it waits at the computer.

Where an agent did not get a note its key turns green, and a press says why: "My computer is off.", "I'm not running any more.", "That did not reach me. Words already wait in my prompt." To say it
again is asked only where that can help. Words that wait, behind a draft in its prompt or for the end of its turn, it tells of once: "That waits until my prompt is free." They wait on the agent's own computer until they can be typed, a day at most and also past the three minutes after which the core gives them up, and go in the order they were said in. Once they are there, a press plays the answer.

- **On a computer whose Harness knows nothing of Chief** a note gets there as a dial's does ([chief.md](chief.md), "A yes is for one question").
- **An agent of another app** (Claude Code in a terminal, a thread of the ChatGPT app) answers as any other. Nobody reads its conversation, but the devices know the end of each of its turns, and tell
  Chief's process of it while it works on what was said through Chief. Once the person types to it there they see what it answers, and nothing is told.

## What is news, and what is spoken

- News: what comes of their notes, the first thing the agent writes after one and what its turn ends with; what waits for them, a question on its screen or an open decision, whoever began that
  work; and a note that did not reach it. Not leave to do something, which is given at the computer alone: only an agent that they spoke to says so, once. Not what comes of words that they typed:
  they are at the computer with that agent then. That an agent is done with work that they did not give it here never is: with a hundred at work every key would be green. Of the last four hours,
  and until they heard it, here or from Chief.
- Of a message that is short and plain (up to 200 letters, no code, no list) its own words are spoken. Of any other a short version by the model of the talk (`prompts/line-says.md`): in the first
  person, in the language they speak, what they asked first, then what it needs of them, as a question. Nothing that is not in the message. No path, no hash, no code; "eleven minutes". It is
  written as the message comes, so that a press is answered at once.
- An agent that asks on its screen: the question, and the choices in few words. One that failed: that it did, and why, in one sentence.
- "Let me look first" is nothing yet: it is not green.
- What it writes behind something they have not heard goes behind that, and one press says it all, the newest three messages at most; only what it told in passing gives way to its answer. A word of theirs begins anew.
- What was heard here counts as told: Chief does not bring it again. What Chief has put to them or told is no news here.

## On the cable

A note is no talk of Chief's protocol ([on the cable](chief.md#on-the-cable)), and has little of it:

| Frame | |
|---|---|
| hello of the Pro `lines:"v4"`, and `chief.ready {lines:true}` | Both know voice notes. To any other `lines` the computer says nothing of them, and a press there records a note as a round dial's does. |
| `voice.begin {agentId:"@chief", to}` | A press on a key that is not green. It alone: the pane comes up by it. |
| `chief.heard {}` | A word as near as theirs was made out: their 20 s begin anew. |
| `voice.end {heard, by}` | The note is over, and nothing answers it. `by:"tap"`: they ended it. `by:"time"`: nobody did. A word that is made out late is in it. |
| `voice.abort` | They threw it away. |
| `chief.over {}` | Another app took the microphone: the Pro ends the note as by `time`. |
| `chief.control {op:"next", to}` | A press on a green key: it waits 10 s at most for its clip. |
| `chief.say {id, to, ends:true}` | The clip that this press asked for. Any other gets -1. |
| `chief.played {id, ok}` | It is over, or they stopped it: both are heard. |
| `chief.news {ids}` | The green keys, whole each time, nine at most. One stays in it until its `chief.played`. One that waits for its clip and is not in it has nothing new after all. |
| `chief.keys {ids}` | How the keys stand, green ones among them, 100 at most; at once as a note goes and as a clip was heard. |
| `chief.control {op:"screen", screen}` | They went there. Also after each `chief.ready`. |

## Between the processes

`chief/types.ts`: `touch` with `to` (a key was pressed), `recorded` (that note is over), `heard` with `to` and `isLeft` (nobody ended it), `outside` (the end of a turn in another app); `ChiefClip.to` and
`.voice`; `Devices.news` and `.keys`. `cable/chiefPro.ts`: a note (`records`, `notes`, `noteSaid`) and a clip. `brain/line/`: `line.ts` (what goes, what a press on green says, the order), `news.ts` (what is
new for them), `says.ts` (what is spoken of a message), `whose.ts`. `chief/voices.ts`: the voices.

Of a Pro with an older image a note goes to its agent by itself, and Chief's process is told of it (`note`); it shows no green, so what comes of that is spoken by Chief's own voice.

## Design: what is stored

What they say is in the agent's own session, as typed. A note, and what they heard of an agent, are lines of `talk.jsonl` with `to`; of the latter with what they had heard by then: `upTo`, the time of
that message, and `words`, a digest of it, as each computer has a time of its own for one message. Which agent has which voice is a line of `settings.jsonl`, the same on all their computers.
`chief-notes.json`: a note that Chief had not taken as Harness ended, until he is there again, ten minutes at most, readable by the person alone.
