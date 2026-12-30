# LIVE: a desk phone for agents

The Pro has two ways to run a team. On the **light** the person trusts Chief: it reads everything, brings what matters and passes on what they say. On **LIVE**
they are in command themselves, as somebody at a switchboard: each tile is a line, a press picks it up, and they talk with that agent, turn by turn, in its own
voice. Then the next one. Chief around it: [chief.md](chief.md).

## What it is like

1. **Press a tile, talk, press it again.** The microphone is open from the first press to the second, and at no other time. Nothing ends it in between: they may stop and
   think. The key is the light's alone while they speak, and the agent's pane comes up on the computer. With the second press it goes to that agent, word for word, as if typed, and
   the key is as it was, at once: nothing there thinks, and nothing says that it was sent.
2. **Green is for them.** Nothing on LIVE speaks by itself. Whatever an agent has for them turns its key green, with one soft chime, also where they talked with it a second ago: it
   answers their call, waits for their decision, or did not get their words. That an agent is done with work that they did not give it here never is: with a hundred at work every
   tile would be green. On LIVE they drive; the rest Chief follows for them.
3. **They press a green one, and it says what is new**, in its own voice, in one to three short sentences. A press more, also while it still speaks, and they talk.
4. **Press another tile** and they are with that one. What they had said to the first goes, and it goes on working.
5. Every agent has a voice of its own, and keeps it.

- A press on the tile that speaks: it stops, and the microphone is open.
- Two presses with nothing said between them: nothing goes to anybody, and nobody says a word.
- A stroke up throws away what they are saying. A swipe to another screen shuts the microphone; what they had said goes.
- A microphone they forgot shuts by itself a minute after the last word, and what they had said goes: all that stands before the first 20 seconds without a word, as what comes
  after may be the room's. By their own press all of it goes, whatever they thought about in between.
- What an agent writes while they talk to it, or while it speaks, they have not heard with that: its key is green right after.
- Whom the words are for is the tile they pressed, always. No name in them changes it, and no model decides it.
- Chief begins nothing while they are on LIVE and touched it or spoke in the last ten minutes. What waits stays on DECISIONS.

## How it looks

A keypad: one dark plate, nine wells in it, and in each stands a key of black glass under one soft light from above and behind; more agents are a stroke further. Figure, name and ring lie
under the glass. A key is a figure and a name, and nothing else (jony and steve drew it; the owner on 2026-12-30: "looks fantastic").

- **Black**: nothing for them. **Green**, the same key in green glass with a lamp under its foot: it has something for them. Green keys call twice every two seconds, all at once, and are
  never quite dark. Nothing else on LIVE has a colour, nothing is amber, and no key throws its light on the next.
- **The figure** works or stands still, as its agent does, and for nothing else: not for words that are on their way. An engine without a figure has its mark, which nods as it works.
- **A press**: the key is all the way down in the same picture. A finger that goes on, to stroke or to swipe, lets it up and has pressed nothing.
- **The key they are on** is up and black, and is the light's alone: the ring in its middle, with no name and no figure, for as long as somebody talks there, they or the agent. Neither
  the ring nor its glow reaches the key's edge. As that ends it goes, and figure and name are back; no ring thinks while their words are made out (the owner, 2026-12-30: "Let's just
  remove the name and give the light the full cell.", and "just press and it stops that animation").
- **A green key that they pressed** blinks no more and stays lit until its voice begins. Then its green goes, and only then its ring comes: never is there both. With no voice within 10 s
  it is at rest, and green again where it still has something.
- **Nothing on a key changes with the length of its name.** It has one row, or two, and ends without dots.
- An agent whose computer is away has no key. While the Pro itself has no computer all of them are dim and still.
- **At the top** stand All and then a word for each app they have agents in: Tim, and behind him the others in the order in which they got their first agent. A tap there shows the
  keys of that app alone, at once, and does nothing on the computer. All has every agent of Tim, on each of their computers, and those of other apps on the computer the Pro hangs on:
  what runs in other apps elsewhere this computer does not know. An app without an agent is not there, and with one app alone there is All and nothing else.

| Places, in px of the glass | |
|---|---|
| A key's place, all of it the finger's | 232 x 210, the first with its corner at 12, 78. They meet with no gap |
| The middle of a key's face | 116 from the left of its place, 95 from its top. What follows is from there |
| The figure | its feet at +12, 64 to 84 high by engine, so that all are of one size to the eye |
| The name | Inter semibold 24, white, its rows 186 wide at most, baselines at +44 and +70 |
| The ring | its middle at -2, .36 of the large one: 127 x 119 at its widest |
| The apps | Inter semibold 25, from x 30, baseline 47, 38 apart. The chosen one white, the others 42 % of it |

| Movement, in ms. "Eased" is x²(3 - 2x) | |
|---|---|
| A press | down at once by 11 px, for 190 at least; let go, 60 at half of that, then up. Figure and name go with the face |
| Green comes, goes | 120, 160, eased |
| The call, every 2000 | two pulses 440 apart: up in 80, full until 200, down until 440; the lamp between .16 and 1 |
| The ring comes, goes | 200, eased. Figure and name go in 140, and come back in the last 160 of it |
| A figure that hardly moves at work | nods by -4 to +3 px, eight steps of 66 |

A name breaks after a space, a hyphen, a dot, a slash or an underscore, where the longer of its two rows is as short as can be; a break that is at no space counts as 20 px more, so
"checkout-flow / redesign" wins over "checkout- / flow redesign". What two rows do not hold ends with the last whole word, and nothing is left hanging there. A single word that is wider than a
row ends with its last whole letter.

The keys and their plate are pictures (`firmware/assets/live`, path-traced, with the panel's own grain in them), and the figures are cut from the firmware's pets on a computer
(`scripts/live_figures.c`). `scripts/gen_live_art.py` packs all of it into 446 KB of the image. The Pro unpacks it into 4.3 MB of PSRAM while the light draws its first
(`main/pod/pod_key.c`), so there is no key that is half made: until then, half a second, there is none. What lies in the glass is mixed with it as light is, not as numbers: a figure adds its
light to the gloss, stands before the lamp of a green key, and the ring shines. At rest nothing is drawn, and a key that calls draws nothing of its neighbours: each key takes a fixed number of
runs, empty ones where it shows nothing.

## What goes to an agent

What they said, and nothing else: no model writes a word of it, and nobody asks "shall I send it". Words the recognizer was not sure of go as they are.

Nobody judges whose words they are: the two presses say so. That is why the microphone never opens by itself here. In an open office, or beside a lamp that talks, a microphone that
opened after each answer had the words of others in it, and a pause that ended a sentence cut theirs in two.

An agent with a question on its screen gets them as its answer; where that takes one of its own answers alone, "the blue one" is that one, by code. A permission prompt
is never answered by voice: the agent says that it waits at the computer. Of an agent that does not get them the key turns green, and a press says why: "That did not reach me. I'm
offline." So it does for words that wait, behind a draft in its prompt or for the end of its turn: "That waits until my prompt is free.", until they are there.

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

A line is a talk of Chief's protocol ([on the cable](chief.md#on-the-cable)) with an agent's id on it, `to`, and one turn long: what they said, or the one clip that a press on a green
key asked for. `over` comes after each, and the microphone does not open by itself. `played`, a cut and `last` hold as there; `pause`, `nothing` and `chief.heard {over}` are not said.

| Frame | |
|---|---|
| hello of the Pro `lines:"v2"`, and `chief.ready {lines:true}` | Both know lines. Else a tap on a tile records a note, as before. |
| `chief.control {op:"talk", to}` | A press on a tile that is not green, or that speaks. `voice.begin {agentId:"@chief", to}` comes with it. |
| `chief.control {op:"next", to}` | A press on a green one: it stays lit until its clip. After 10 s with none it is at rest again. |
| `voice.begin {agentId:"@chief", to}` | From a press to the next. Its words are for `to`, whatever is pressed meanwhile. |
| `chief.heard` | There are more words: the minute after which a forgotten microphone shuts begins anew. |
| `chief.control {op:"screen", screen:"live"\|"light"\|"decisions"}` | They went there. Also after each `chief.ready`. |
| `chief.say {…, to}` | That agent speaks. It comes after a `next` alone. Taken on LIVE alone and of an agent that has a tile, else refused (-1). |
| `chief.news {ids}` | The green tiles, whole each time, nine at most, as many as one screen has: who asks them first, then the newest. The next one is among them once they have heard one. One that was not in the last list chimes, where they are on LIVE and nobody talks: also while their words are on the way. The key they are on is in none from the press to its `over`: how that looks is the Pro's own. With none told 1.5 s after a `chief.ready` none is green. |
| `chief.sent {id, to}` | `to` has their words. The key shows nothing of it. |

A press on another tile while a recording is under way ends that with `voice.end`; a talk with Chief is over (`over` by `tap`). The tile of the line is always on the glass: a grid that
shows another page goes there. On LIVE green is news alone, and no other alert makes a sound there. To a computer that does not know lines, green is who asks. Two quick taps on a tile
are one.

Tiles stand still while they are on LIVE. As they come to it the green ones stand first, the newest news in front, then who asks, then the agents they talked to last. One that turns green outside
the glass shows as a short green bar at the edge on its side.

## Between the processes

`chief/types.ts`: `to` on `touch` and `heard`; `screen`; `ChiefClip.to` and `.voice`; `Devices.news`. `brain/line/`: `line.ts` (which line is open, what goes, what a press on green says),
`news.ts` (what is new for them), `says.ts` (what is spoken of a message). `chief/voices.ts`: the voices. `brain.ts` gives the line what has a `to`, and the talk with Chief all else.

With a Pro that does not know lines, what they said in a note from LIVE is told as `{ note: { to, text } }`, and that agent's answer is spoken as a clip without `to`; what they say next goes to it.

## Design: what is stored

What they say is in the agent's own session, as typed. What was spoken is a line of `talk.jsonl` with `to`. Which agent has which voice is a line of `settings.jsonl`, the same on all their
computers.
