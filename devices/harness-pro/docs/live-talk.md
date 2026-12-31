# LIVE: a desk phone for agents

The Pro has two ways to run a team. On the **light** the person trusts Chief: it reads everything, brings what matters and passes on what they say. On **LIVE**
they are in command themselves, as somebody at a switchboard: each tile is a line, a press picks it up, and they talk with that agent, turn by turn, in its own
voice. Then the next one. Chief around it: [chief.md](chief.md).

## What it is like

1. **Press a tile and talk.** The key is its pet's and the light's alone while they are on its line, and the agent's pane comes up on the computer. When they are through, what they said goes to
   that agent, word for word, as if typed. Nothing thinks there, and nothing says that it was sent.
2. **The line stays open**, and so does the microphone, for twenty seconds that each turn begins anew, theirs or the agent's. What it answers meanwhile it says at once, in its own
   voice, and they go on: back and forth, as with anybody.
3. **It ends by itself** once nobody has said a word for twenty seconds, whatever noise the room makes. Nothing has to be pressed. The agent goes on working, and what it has for them
   later is green.
4. **Green is for them.** What an agent has for them that is on no line with them turns its key green, without a sound: it answers their call, waits for their decision, or did not
   get their words. That an agent is done with work that they did not give it here never is: with a hundred at work every tile would be green. On LIVE they drive; the rest Chief
   follows for them. Nobody speaks here but the one whose line is open.
5. **They press a green one, and it says what is new**, in one to three short sentences. Then they are on its line, as after 1: they answer, or leave it.
6. **Press another tile** and they are with that one. What they had said to the first goes, and it goes on working.
7. Every agent has a voice of its own, and keeps it.

- **It is a phone** (2026-12-30): a press on a key picks up, and a press on the key whose line is open hangs up,
  always. What they were saying goes, at once. An agent that speaks stops, and that counts as heard; a green one that has not begun yet is still green. Who presses in the 0.4 s after a
  line has ended by itself, or as it ends, meant to hang up: nothing begins.
- **The twenty seconds** are real time, from the last word of the last turn that was surely theirs, or from the end of what an agent said. Nothing the room does holds a line beyond them: no
  hum, no music, no words of people farther off, however many are made out. Only two things do: a clip of the agent that is on its way, and a voice as near as theirs that began before they
  were over. That one is heard out, through every pause in which the computer holds the sentence open, and the line waits until it is known whose words those were: theirs begin twenty new ones, else it is over at that moment, whatever has been said since.
  On the light it is the same.
- As near as theirs is a voice at least half as loud as their own words, and half as loud again as what never stops behind it. How loud those are the Pro knows from a recording that began with
  their press, and from each turn that `renews`. Their pause, too, begins as the near voice stops: others who talk on undo it no more than a fan does.
- A stroke up throws away what they are saying. A swipe to another screen ends the line; what they had said goes.
- A call on the computer, or a dictation, that begins while a line is open ends it: what they say then is for that app. A line that they open beside a call goes on.
- What an agent writes while they are saying something waits until that has gone. What it writes after the line is over is green right then.
- Whom the words are for is the tile they pressed, always. No name in them changes it, and no model decides it.
- Chief begins nothing while they are on LIVE and touched it or spoke in the last ten minutes. What waits stays on DECISIONS.

## When they are through

No length of silence tells it, on the light or here: the model of the talk is asked, of what they said and what the agent said before it, and asked again as the silence grows
([chief.md](chief.md), the end of a turn). **What is whole goes 2.5 s after their last sound, and up to 3.95 s the more they have said; what only tells something, and wants nothing yet, after five; what is not whole is waited for as long as it reads so, 14 s at the most, and 3.5 s where the
model tells nothing.** An agent takes five seconds and more for its first word, so nobody waits for the end of a sentence here, and it never gets half of one while they look for
the word. Who is in a hurry presses.

Where it goes too early all the same, nothing is lost and nobody talks into it: the microphone is open again at once, with no word missing between the two, and what they add goes to
the agent after it.

## Whose words they are

Right after a press of theirs on a tile that was not green they are theirs: the press says so. From then on the microphone has opened by itself, in an open office, beside a lamp that
talks, and hears whoever is there. So the model of the talk is asked, beside the other question and in the same moment, whether what was said is for that agent or for somebody in the
room: by what the agent said last, what they said to it before, and how loud it was against them. What is for somebody else goes to nobody, and does not begin the twenty seconds anew.
In doubt it goes, as they would think that it had; but a bare yes or no goes from nobody who is plainly farther off. While no model answers, the loudness alone tells, and
after three such turns in a row the line gets no more time and what the agent has is green: a lamp and an agent that answer each other would never stop. How loud that is their first words after a press tell, and
what was surely theirs on the light. `brain/line/whose.ts`, measured by `brain/testing/lineWhomScore.ts`.

## How it looks

A keypad: one dark plate, nine wells in it, and in each stands a key of black glass under one soft light from above and behind; more agents are a stroke further. Figure, name and ring lie
under the glass. A key is a figure and a name, and nothing else (approved on 2026-12-30).

- **Black**: nothing for them. **Green**, the same key in green glass with a lamp under its foot: it has something for them. Green keys call twice every two seconds, all at once, and are
  never quite dark. Nothing else on LIVE has a colour, nothing is amber, and no key throws its light on the next.
- **The figure** works or stands still, as its agent does, and for nothing else: not for words that are on their way. An engine without a figure has its mark, which nods as it works: all marks
  on one and the same dark rounded square, and none of them a bright one, which would call as a green key does (the lead, 2026-12-30).
- **A press**: the key is all the way down in the same picture. A finger that goes on, to stroke or to swipe, lets it up and has pressed nothing.
- **A stroke** moves the keys with the finger, and as it leaves they go on as fast as it was, slow down as by friction, and come to rest on a whole row: a stroke goes a row on, a quick flick up
  to six. A finger on them while they move holds them and presses none; 12 px before its place a key can be pressed. Past the first and the last row they give way by 14 px and come back.
  The line of apps does the same, and rests anywhere.
- **The plate lies over the keys.** As they move they go in under its edges, above and below, which throw a soft shadow on them; at rest there is none. The light of a green key that is out of
  sight comes out under the edge on its side, in its column, and calls with the others.
- **The key whose line is open** is up and black, with no name and no figure, for as long as the line is open. While they talk its agent's own pet listens there, and while the agent
  speaks there is the ring in its middle, which moves with that voice, and with theirs where the engine has no pet (Claude, Codex, Muse and Fo have one). Nobody thinks there. Neither the
  pet nor the ring nor its glow reaches the key's edge. As they hang up with something said, by a second press or on another key, the pet sends their words: once, to its end (`ph_live_pet`).
  Then figure and name are back; nothing says "Sent". Where they said nothing, or the words did not arrive, nothing is sent and the key is as it was at once (2026-12-31).
- **A green key that they pressed** blinks no more and stays lit until its voice begins. Then its green goes, and only then its ring comes: never is there both. With no voice within 10 s
  it is at rest, and green again where it still has something.
- **Nothing on a key changes with the length of its name.** It has one row, or two, and ends without dots.
- An agent whose computer is away has no key. While the Pro itself has no computer all of them are dim and still, and the line above them is as dim.
- **At the top** stand All and then a word for each app they have agents in: Tim, and behind him the others in the order in which they got their first agent. A tap there shows the
  keys of that app alone, at once, and does nothing on the computer. All has every agent of Tim, on each of their computers, and those of other apps on the computer the Pro hangs on:
  what runs in other apps elsewhere this computer does not know. An app without an agent is not there, and with one app alone there is All and nothing else.

| Places, in px of the glass | |
|---|---|
| A key's place, all of it the finger's | 232 x 210, the first with its corner at 12, 78. They meet with no gap |
| The middle of a key's face | 116 from the left of its place, 95 from its top. What follows is from there |
| The figure | its feet at +12, 64 to 84 high by engine, so that all are of one size to the eye |
| The name | Inter semibold 24, white, its rows 176 wide at most, baselines at +43 and +69 |
| The pet that listens or sends | its middle at -2, 132 x 132, Claude's 176 x 176: it is wide |
| The ring | its middle at -2, .36 of the large one: 127 x 119 at its widest |
| The apps | Inter semibold 25, from x 30, baseline 47, 38 apart. The chosen one white, the others 42 % of it |

| Movement, in ms. "Eased" is x²(3 - 2x) | |
|---|---|
| A press | down at once by 11 px, for 190 at least; let go, 60 at half of that, then up. Figure and name go with the face |
| Green comes, goes | 120, 160, eased |
| A stroke, once the finger has left | to the next row 200 to 350; farther with the finger's speed, 3,000 px a second at the most, slowed evenly by 5,000 in each: six rows in 860. From 250 px a second it goes on to the next row and never back |
| The shadow of an edge | 14 px deep, two thirds of the light gone at the edge; whole once a key has gone 24 px under it |
| The light under an edge | 16 px deep, as wide as a key; it goes as the first 60 px of the key itself come into sight |
| The call, every 2000 | two pulses 440 apart: up in 80, full until 200, down until 440; the lamp between .16 and 1 |
| The ring comes, goes | 200, eased. Figure and name go in 140, and come back in the last 160 of it |
| A figure that hardly moves at work | nods by -4 to +3 px, eight steps of 66 |

A name breaks after a space, a hyphen, a dot, a slash or an underscore, where the longer of its two rows is as short as can be; a break that is at no space counts as 20 px more, so
"checkout-flow / redesign" wins over "checkout- / flow redesign". What two rows do not hold ends with the last whole word, and nothing is left hanging there. A single word that is wider than a
row breaks before a capital that follows a small letter, and else ends with its last whole letter.

The keys and their plate are pictures (`firmware/assets/live`, path-traced, with the panel's own grain in them), and the figures are cut from the firmware's pets on a computer
(`scripts/live_figures.c`), the marks from the logos in `.github/assets/engines`. `scripts/gen_live_art.py` packs all of it into 463 KB of the image. The Pro unpacks it into 4.5 MB of PSRAM while the light draws its first
(`main/pod/pod_key.c`), so there is no key that is half made: until then, half a second, there is none. What lies in the glass is mixed with it as light is, not as numbers: a figure adds its
light to the gloss, stands before the lamp of a green key, and the ring shines. At rest nothing is drawn, and a key that calls draws nothing of its neighbours: each key takes a fixed number of
runs, empty ones where it shows nothing.

## What goes to an agent

What they said, and nothing else: no model writes a word of it, and nobody asks "shall I send it". Words the recognizer was not sure of go as they are.

An agent with a question on its screen gets them as its answer, where they had heard that question as they began: one that opens while they talk is said behind their words, and those
are none to it. Where it takes one of its own answers alone, "the blue one" is that one, by code. A permission prompt is never answered by voice: the agent says that it waits at the
computer. Of an agent that does not get them the key turns green, and a press says why: "That did not reach me. I'm
offline." So it does for words that wait, behind a draft in its prompt or for the end of its turn: "That waits until my prompt is free.", until they are there. It says so once, and not after each sentence: while it speaks their microphone is shut.

A tile may be an agent outside Harness, as Claude Code in another terminal or a thread of the ChatGPT app. It has their words, but what it writes is never read here: its key is green once,
for "I'm in another app, and I answer there.", and then never.

## What is news, and what is spoken

- News: what comes of their words of LIVE, the first thing the agent writes after them and what its turn ends with; what waits for them, a question on its screen or an open decision,
  whoever began that work; and words of theirs that did not reach it. Not leave to do something, which is given at the computer alone: only an agent that they called says so, once. Not
  what comes of words that they typed: they are at the computer with that agent then, also where they had called it before. Of the last four hours, and until they heard it, here or from
  Chief. What they type tells that they have read what was there before it, and what they say here does not: they see none of it. An agent that went on working after its question says the
  question, and not what it wrote of its work.
- Of a message that is short and plain (up to 200 letters, no code, no list) its own words are spoken. Of any other a short version by the model of the talk
  (`prompts/line-says.md`): in the first person, in the language they speak, what they asked first, then what it needs of them, as a question. Nothing that is not in the
  message. No path, no hash, no code; "eleven minutes". It is written as the message comes, so that a press is answered at once.
- An agent that asks on its screen: the question, and the choices in few words. One that failed: that it did, and why, in one sentence.
- "Let me look first" is nothing yet: it is not green.
- What was heard here counts as told: Chief does not bring it again. What Chief has put to them or told is no news here.

## On the cable

A line is a talk of Chief's protocol ([on the cable](chief.md#on-the-cable)) with an agent's id on it, `to`: what holds there of a pause, `hold`, `over`, the twenty seconds, `played` and
a cut holds here. Three things are its own. Each turn of theirs is a recording of its own, and the next one begins as that ends, with nothing lost between them: the light never thinks.
A clip of the line's agent is taken as long as they are saying nothing, whatever it answers. And a press on its tile ends the recording and the talk, by `tap`.

| Frame | |
|---|---|
| hello of the Pro `lines:"v3"`, and `chief.ready {lines:true}` | Both know lines. Else a tap on a tile records a note, as before. |
| `chief.control {op:"talk", to}` | A press on a tile that is not green. `voice.begin {agentId:"@chief", to}` comes with it. |
| `chief.control {op:"next", to}` | A press on a green one: it stays lit until its clip. After 10 s with none it is at rest again. |
| `voice.begin {agentId:"@chief", to}` | One turn of theirs. Its words are for `to`, whatever is pressed meanwhile. |
| `chief.heard {hold?, over?}` | As on the light. `over`: what they said goes now, and the line stays open. With neither the Pro ends the turn by itself after a pause of 2.5 s, where the light waits one: a computer that is slow with its `hold` cuts nobody off. |
| `voice.end {heard}` | That turn is over, by a pause, by time, or as they press another tile. Never `voice.abort`: a low word that the Pro's own ear missed may still be made out, and goes. That one is for a stroke up, and for a recording in which no word was made out, as it gives way to a clip. One with the words of others in it gives way with `voice.end`: the computer knows whose they were. |
| `chief.end {to, renews?}` | One for each `voice.end` of the open line, in order, once it is known whose words they were. Without `renews` they were not theirs: they have taken their share of the twenty seconds, and where those are over the line is, at that moment. One whose `to` is not the open line means nothing. After a `next`: nothing is new after all, and the microphone opens. |
| `chief.control {op:"last", by:"tap"}` | A press on the tile whose line is open, or a swipe away, while they are heard: `voice.end` comes with it, and `over` by `tap` right behind, without waiting for anything. While its agent speaks: `chief.played {ok:false}`, and `over`. Before its first sound: `over` alone; what is still sent of that clip gets -1. |
| `chief.control {op:"screen", screen:"live"\|"light"\|"decisions"}` | They went there. Also after each `chief.ready`. |
| `chief.say {…, to}` | That agent speaks: after a `next`, or on its own line. Taken on LIVE alone and of an agent that has a tile, else refused (-1); and so it is while they say something: a voice as near as theirs was heard and a word was made out, or one was heard within the last second or two. The words of others farther off keep no agent from speaking. How near that is the Pro knows by how loud their own words were, after a press or in a turn that `renews`; until then any voice may be theirs for its first 1.5 s. A colleague, or an office that hums, keeps no agent from speaking. Where no word came of what it was refused for, the Pro begins the next recording by itself, and the clip is offered with that. |
| `chief.news {ids}` | The green tiles, whole each time, nine at most, as many as one screen has: who asks them first, then the newest. The next one is among them once they have heard one. The key whose line is open is in none until its `over`: how that looks is the Pro's own. With none told 1.5 s after a `chief.ready` none is green. |
| `chief.sent {id, to}` | `to` has their words. The key shows nothing of it. |

A press on another tile while a recording is under way ends that with `voice.end`; a talk with Chief is over (`over` by `tap`). The tile of the line is always on the glass: a grid that
shows another page goes there. On LIVE green is news alone, and no other alert makes a sound there. To a computer that does not know lines, green is who asks. Two quick taps on a tile
are one.

Tiles stand still while they are on LIVE. As they come to it the green ones stand first, the newest news in front, then who asks, then the agents they talked to last. The light
of one that turns green out of sight comes out under the edge of the plate.

## Between the processes

`chief/types.ts`: `to` on `touch` and `heard`; `screen`; `ChiefClip.to` and `.voice`; `Devices.news`. `brain/line/`: `line.ts` (which line is open, what goes, what a press on green says),
`news.ts` (what is new for them), `says.ts` (what is spoken of a message), `whose.ts` (whether what was heard is for the agent). `chief/voices.ts`: the voices. `brain.ts` gives the line what has a `to`, and the talk with Chief all else.

With a Pro that does not know lines, what they said in a note from LIVE is told as `{ note: { to, text } }`, and that agent's answer is spoken as a clip without `to`; what they say next goes to it.

## Design: what is stored

What they say is in the agent's own session, as typed. What they heard is a line of `talk.jsonl` with `to`, written once they did, and with what they had heard by then: `upTo`, the time of that message, and `words`, a digest
of it, as each computer has a time of its own for one message. Which agent has which voice is a line of `settings.jsonl`, the same on all their
computers.
