# Chief, end to end: what proves that it works

**What this part is.** 48 files `cli/e2e/chief*.e2e.ts` and `dialChief*.e2e.ts`, 414 stories. Each starts a whole computer: the real daemon, the real devices process, Chief's real process with its three Claude Code sessions, and agents. Only what lies outside is a stand-in, all of it in `cli/e2e/harness/`:

- `chiefWorld.ts`: one computer (or two) with everything on it. `says(agent, words)`: an agent ends its turn with that. `tell(words)`: the person says it to the Pro. `given(agent, part)`: what that agent got. `why()`: Chief's own diary, the first thing to read when something is red. `later(ms)`: the clock moves on.
- `chiefPro.ts`: the Pro as the computer sees it, over a real pty; `broken` lists every breach of the contract. `chiefRelay.ts`: the model and the voice. `chiefMind.ts` (`StoryMind`): what the model says in a story. `fakeBackend.ts`: speech to text.
- The way testers install it and go back: `devices/harness-pro/scripts/chief-try.sh`, `chief-leave.sh`; `chiefInstall.e2e.ts`, `test_chief_install.sh`.

**One file** (in `cli`; the bundle takes 10 s, build it once):

    BUNDLE_OUT_DIR=/tmp/b node build-bundle.mjs --test-home
    E2E_BUNDLE_PATH=/tmp/b/cli.js TMPDIR=/tmp CHIEF_PAUSE=250 npx vitest run --config vitest.e2e.config.ts --reporter=verbose e2e/chiefOrders.e2e.ts [-t "words of its name"]

**All of it**: about 280 minutes of stories, so 25 to 30 on 24 cores with 11 processes. Split the long files or you wait for one of them: `E2E_STORIES=3/10` runs the third tenth of chiefTalk, chiefFailures, chiefNews and chiefIdeas; the others by `-t`. Count at the end that every story has run (`npx vitest list`): I once left five out for a whole night. The specs, `npx vitest run src/chief`, are 10,000 in four minutes.

| Variable | What it does |
|---|---|
| `CHIEF_PAUSE=250` | everything they say ends with the pause that a real Pro tells of. This is the round that counts |
| `CHIEF_FINAL_MS=250` | words are made out as late as a real recognizer does. Never 300: that ties with the devices' own limit |
| `CHIEF_SEED`, `CHIEF_STEPS`, `CHIEF_NAMES` | chiefWalk, chiefOffice, chiefHurry: steps by chance; the seed plays them again |
| `CHIEF_APART=0.25` | chiefOffice: how loud the next desk is, 12 dB lower here |
| `CHIEF_OLD_BUILD=<cli.js>` | chiefEvening, chiefPassing, chiefCircles: the build that an update comes from |

**Which file guards what**

- *A wrong send, the worst fault there is*: chiefOrders, chiefPhrases (230 sentences against a model that takes each for a yes), chiefBadModel, chiefIdeaWords (200 sentences said to an idea), chiefWalk. The walk found what nobody had thought of: run it with a new seed after every change of what counts as a yes.
- *What goes wrong outside*: chiefFailures (model, voice, Harness, cable), chiefDoor (the talk's model refuses, hangs, only keeps the line alive), chiefUpdate, chiefEvening, chiefPassing. *Privacy*: chiefSecurity.
- *Rooms*: chiefRoom, chiefBeside, chiefOffice, chiefLoud. *What was heard*: chiefHeard, chiefWords, chiefPause, chiefHurry. *Ideas*: chiefIdea, chiefIdeas. *Two computers*: chiefComputers, dialChiefFleet.

**A red means something only after this**

1. Play that story alone on the same bundle. Above a load of 60 every waiting time lies.
2. Read `why()` in its output: it says what was heard, what was decided, by code or by the model, and why.
3. Look whether the story still says what is right: half of my reds were a sentence of Chief's that had changed on purpose.
4. New words are tried first as a plain list against the function that reads them (a second for 200 sentences, `npx tsx`), then end to end.

**Known to be red by chance**

- chiefBeside "a few metres apart" without `CHIEF_PAUSE`: both Chiefs speak in the same 20 ms, which no Pro does.
- chiefOffice: about one day in three has one wrong send. That is no flake but the first point below.
- Several worlds in one test process: one that starts or ends makes the others wait; "no answer in 12 s" is then nobody's fault.
- **A run that is stopped from outside leaves its worlds behind**, each with a tmux server and its terminals. 107 of mine held 287 of a Mac's 511, and then nobody could open a pane. Let runs end, or look afterwards: `ps -axo pid,etime,command | grep 'tmux start-server'`, and `lsof -U -p <pid>` names the world's folder (`htmux-…`). End only those of your own.
- After `later()` of a minute or more the computer takes itself for one that slept and opens its cable anew: wait for `chief.ready`, or what is said next is never heard.

**Open, the worst first**

1. **Two Pros within earshot, both in a talk: an answer reaches the wrong agent**, about 1 sentence in 40 at 12 dB, 1 in 20 in a loud office. One "Yes." counts in both microphones while both Chiefs have just asked; and in the first half minute nobody's voice is known (`brain/talk.ts`, `doubtsWhose`). See it: `CHIEF_SEED=12 CHIEF_STEPS=14 CHIEF_APART=0.25`, chiefOffice, seeds 12 to 24. I would add the pitch of the voice as a second sign beside loudness. Until then only one of them talks, and the other Pro is held quiet.
2. **"Any ideas?" can be a promise that nobody keeps.** Within 15 minutes of a round, or at a second computer where Think does not run, they hear "Let me think, I'll come to you when I have one", and nobody thinks (`brain/ideas.ts` `turn()`, `ASKED_MS`; `brain/brain.ts`, `next`). Say when instead, and pass the question to the computer that thinks.
3. **An idea's order may hold a second job that they do not hear.** Code stops what deletes, pays, publishes, stops or writes to people; anything else needs two of three voices (`brain/ideas.ts` `hold()`). Example: they hear "Shall I have Shop mend the page order?", and the order ends "and move the shop to the new address". I would have the whole order shown on the Pro before the yes.
4. **A round of ideas that a restart cuts off is begun again and paid again**, five minutes after each start: the time is written down at its end (`over()`). Write it down first.
5. **The talk's model breaks off after its first words** (`brain/door.ts` steps in only before them): in the middle of the first sentence they hear "I can't think right now. Ask me again in a minute." after 5 s, though our own model is there; after a whole sentence they hear that one, and nothing says that there was more. I would let ours answer in the first case.
6. After Harness starts again with the Pro plugged in, the first words come 20 s later (`GATHER_MS`, `brain/opening.ts`). It is meant so, and feels long to who sits there.

**Tried and dropped**

- A round without pauses beside the one with them: it found nothing of its own but races that no Pro has.
- `ps -p A,B` in the tests' helper: 0.9 s on macOS 26.5.1 against 5 ms for one process, and the whole test process stood still.
- Telling a wrong send by the words that reached the agent alone: the walk also has to know what Chief had asked last. Its judge was wrong more often than Chief; read the steps before you believe either.
- Tests with the real model as a gate: they differ from run to run. They are for choosing words and models (`brain/testing/talkScore.ts`), not for saying whether a build is good.

**What none of this can show**: the real model's judgement, real voices and accents, the microphone in a room, and a whole day of use. Everything serious that came after a green gate came from there.
