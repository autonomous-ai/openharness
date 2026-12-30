# LIVE: a desk phone for agents

The Pro has two ways to run a team. On the **light** the person trusts Chief: it reads everything, brings what matters and passes on what they say. On **LIVE**
they are in command themselves, as somebody at a switchboard: each tile is a line, a press picks it up, and they talk with that agent, turn by turn, in its own
voice. Then the next one. Chief around it: [chief.md](chief.md).

## What it is like

1. **Press a tile, talk.** The microphone is open at once, the tile is lit as the light is while they speak, and the agent's pane comes up on the computer. They are
   done after two seconds without a word, or as they press the tile again: it goes to that agent, word for word, as if typed. The tile says "Sent".
2. **It answers, in its own voice.** While they are still on that line its answer is spoken as soon as it is there, in one to three short sentences, and the
   microphone opens again, for 20 s: back and forth, with no press.
3. **Press another tile** and they are with that one. The first goes on working. What they had said to it goes.
4. **Green is news.** An agent that has something new for them turns its tile green, with one soft chime. They press it: it says what is new, then it listens.
5. Every agent has a voice of its own, and keeps it.

- A press on a tile with nothing new, and 2.5 s without a word: it says where it stands, in a sentence.
- A press on the tile that speaks: it stops and listens. On the one that listens: what they said until then goes, and the line is closed; with nothing said it is only closed.
- A stroke up throws away what they are saying, and closes the line. A swipe to another screen closes the line; what they had said goes.
- 20 s without a word close the line. The agent's answer still opens it again by itself for a minute after their last word to it, if they are on LIVE and on no
  other line. Later, or from any other line, it is green.
- Whom the words are for is the tile they pressed, always. No name in them changes it, and no model decides it.
- Chief begins nothing while they are on LIVE and touched it or spoke in the last ten minutes. What waits stays on DECISIONS.

## What goes to an agent

What they said, and nothing else: no model writes a word of it, and nobody asks "shall I send it". Words the recognizer was not sure of go as they are.

The first words after a press are theirs. Later ones, in the 20 s, may be a colleague's: one word of the model (`prompts/line-whom.md`), and how loud their own first
words were, say whose, and in doubt they are theirs. That holds as well for what was being recorded as they pressed another tile. Never doubted are a yes, a no or one
of the ways to what the agent has just asked, the same said again within 20 s, and what they sent with a press on the tile. What is nobody's goes nowhere.

An agent with a question on its screen gets them as its answer; where that takes one of its own answers alone, "the blue one" is that one, by code. A permission prompt
is never answered by voice: the agent says that it waits at the computer. An agent that does not get them says so: "That did not reach me. I'm offline.", or its tile
turns green for that, where they are with another by then.

A tile may be an agent outside Harness, as Claude Code in another terminal or a thread of the ChatGPT app. It has their words, but what it writes is never read here: it says once "I'm in
another app, and I answer there.", and its tile is never green.

## What is news, and what is spoken

- News: a message of the agent's that they have not heard, and that is for them. Its turn is over and they had begun it, or it was the first thing it wrote after
  their words of LIVE, or it has a question for them. Of the last four hours. No longer: once they heard it, here or from Chief, or wrote to that agent since. An agent
  that went on working after its question says the question, and not what it wrote of its work.
- Of a message that is short and plain (up to 200 letters, no code, no list) its own words are spoken. Of any other a short version by the model of the talk
  (`prompts/line-says.md`): in the first person, in the language they speak, what they asked first, then what it needs of them, as a question. Nothing that is not in the
  message. No path, no hash, no code; "eleven minutes". It is written as the message comes, so that a press is answered at once.
- An agent that asks on its screen: the question, and the choices in few words. One that failed: that it did, and why, in one sentence.
- "Let me look first" is nothing yet: it is neither spoken nor green. What comes while an agent speaks on its line is next.
- What was heard here counts as told: Chief does not bring it again. What Chief has put to them or told is no news here.

## On the cable

A line is a talk of Chief's protocol ([on the cable](chief.md#on-the-cable)) with an agent's id on it, `to`. All its rules on `heard`, the 20 s, `played`, a cut, `last` and `over`
hold; only a pause is 2 s, not 1.05, and `pause` is not said.

| Frame | |
|---|---|
| hello of the Pro `lines:"v1"`, and `chief.ready {lines:true}` | Both know lines. Else a tap on a tile records a note, as before. |
| `chief.control {op:"talk", to}` | A press on a tile that is not green. `voice.begin {agentId:"@chief", to}` comes with it. |
| `chief.control {op:"next", to}` | A press on a green one: the tile thinks until its clip, no microphone. After 10 s with none it opens. |
| `voice.begin {agentId:"@chief", to}` | Each recording of a line. Its words are for `to`, whatever is pressed meanwhile. |
| `chief.control {op:"nothing", to}` | 2.5 s after `talk`, and nobody spoke, once a line. |
| `chief.control {op:"screen", screen:"live"\|"light"\|"decisions"}` | They went there. Also after each `chief.ready`. |
| `chief.say {…, to}` | That agent speaks, and its tile is lit. Taken on LIVE alone and of an agent that has a tile, else refused (-1). The microphone then opens for `to`. |
| `chief.news {ids}` | The green tiles, whole each time, 100 at most. One that was not in the last list chimes, where they are on LIVE and no talk is on. With none told 1.5 s after a `chief.ready` none is green. |
| `chief.sent {id, to}` | `to` has their words: "Sent" on its tile for 1.5 s, also while the microphone is open. |

A press on another tile while a recording is under way ends that with `voice.end`; a talk with Chief is over (`over` by `tap`). The tile of the line is always on the glass: a grid that
shows another page goes there. On LIVE green is news alone: "Sent" is in the light's blue, a working agent's clock is grey, and no other alert makes a sound there. Two quick
taps on a tile are one.

Tiles stand still while they are on LIVE. As they come to it the green ones stand first, the newest news in front, then who asks, then the agents they talked to last. One that turns green outside
the glass shows as a short green bar at the edge on its side.

## Between the processes

`chief/types.ts`: `to` on `touch`, `nothing` and `heard`; `screen`; `ChiefClip.to` and `.voice`; `Devices.news`. `brain/line/`: `line.ts` (which line is open, what goes, what is spoken when),
`news.ts` (what is new for them), `says.ts` (what is spoken of a message). `chief/voices.ts`: the voices. `brain.ts` gives the line what has a `to`, and the talk with Chief all else.

With a Pro that does not know lines, what they said in a note from LIVE is told as `{ note: { to, text } }`, and that agent's answer is spoken as a clip without `to`; what they say next goes to it.

## Design: what is stored

What they say is in the agent's own session, as typed. What was spoken is a line of `talk.jsonl` with `to`. Which agent has which voice is a line of `settings.jsonl`, the same on all their
computers.
