# Chief: what is said, what it means, what is sent

For whoever takes over the talk in `cli/src/chief/brain/`. Think and the ideas are on [their own page](chief-think.md), and whose words they were
(`room.ts`, `toWhom.ts`) on [the computer's](chief-computer.md). The behavior is in [chief.md](chief.md): where this page differs, that one is right.

## What it is
A sentence comes in, made out already. This part decides what it is to, what goes to which agent, and what Chief says. Code answers first wherever the words are
clear, and the model has the rest. Nothing a model says or does sends anything by itself: `deliver.ts` holds it to the person's own words.

- `talk.ts`: lines from the devices, turns, two recordings that belong together, when Chief begins a talk.
- `talk/byCode.ts`: the rules, in order. The first that fits answers. Where a new one stands matters more than what it says.
- `talk/byModel.ts`: asks the model, and holds its answer to what was done. `talk/says.ts`: every answer ends in `finish`. `talk/stands.ts`: what is before them.
- `deliver.ts`: the only place that sends. `decisions.ts`: what waits, on every computer the same. `initiative.ts`: an idea of Chief's once it is open.
- `heard.ts`, `words.ts`, `lead.ts`, `picking.ts`, `when.ts`, `time.ts`, `plain.ts`, `names.ts`: readers. One sentence in, no state. Word lists live in `words.ts`.

What must stay so: an answer goes only to the question before them, or to one they name. In doubt Chief asks back: one question too many is better than one message
nobody meant. Code never turns their meaning round. Nothing goes because the model did nothing. No words that are for Chief end in silence.

## Whom an order is for
The model that holds the talk says so, and nothing else does. Until 2026-12-30 code read orders by names and phrases ("tell Docs to wait"), refused what the model
picked where no name fitted, and asked "Which one?" by itself. On an afternoon of real use the model had the right agent twice and was refused. The owner decided
that day: no rule by names beside it, and no second model. Do not put a rule by names back, nor a second reader that checks the first.

- **What it is given** (`brief.ts`): every agent that runs, by its name; the twelve that they wrote to last first, with when and what they wrote; what each said last, as far as
  there is room; and the twenty that stopped last, as an order for one of them is for no other. Where it picks wrong, look first at what it was not told.
- **What it calls** (`tools.ts`, `tell`): `agents`, or `["everyone"]`; `message`, the order as the agent is to read it; `who`, their own words for whom it is for ("the PM", "it"),
  which are left out of the message; `words`, their own words for the order. With another order for each of several agents it calls `tell` for each, all in one message. Claude
  Code runs those one after another, and the first while the next is still being written (`Calls` in `session.ts`). They hear of all of them at once, and the same order in several
  calls is one order for all of those agents.
- **What goes** is `message` as the model wrote it, and beneath it what they said aloud: an agent that finds the two apart sees it. Code never writes a message. Until
  2026-12-30 it put their whole sentence in its place where it had doubts, and an agent whose order was "Go on." got "Tell Newsletter to stop and Docs to go on.".
- **What code still holds back** (`deliver.ts`, `tell`). Refused, with the reason, so that the model may say it again: a number that nobody said in this talk; a message with a word that nobody
  said, where the talk's model reads that it says more than they did (`adds.ts`: "...and delete the old releases", and not "How high did you fly?" for "Ask Kite how high it flew."); a message that turns their words round ("don't tell Docs to deploy" and "Deploy."); one that says no more than to whom; a yes or a
  no that is to something else. The same order goes once in a turn, and one for an agent that does not run goes to nobody, which they are told. Asked first are words the recognizer
  doubts, the end of a whole project, and more than two agents at once.
- **In a spec** `obeys` (`testing/fakes.ts`) stands in for it: it calls `tell` for an order that names its agent as it is written. How well the real one does is measured with
  `testing/orderCases.ts`; `testing/orderCasesUnseen.ts` is for the end, and whoever writes the prompt does not read it.
- "Yes, and tell Shelf to wait" is the model's whole: `decide` for the one that asked, and `tell` for Shelf. Code sees to it that neither gets the other's words
  (`theirPart` in `other.ts` for the answer, `starts` in `tell` for the order). It never sends the yes by itself: "yes, tell Docs" may be all one thing.

## Tests
- `cd cli && npx vitest run src/chief`: 9,600 specs, a minute and a half with five workers on an idle Mac, three to five minutes under load. One file: seconds.
- Types: `tsc` over the whole CLI needs `--max-old-space-size=8192`, and dies without a word below that. A tsconfig that includes only `src/chief` takes 15 s.
- Stories, with the real Claude Code and a stand-in model: `TMPDIR=/tmp E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts e2e/chiefIdea.e2e.ts`. Two to four
  minutes a file. For this part: `chiefIdea`, `chiefIdeaWords`, `chiefHeard`, `chiefOrders`, `chiefPause`, `chiefWalk`. Run them alone.
- Red without a fault, above a load of about 40: `watch/page.spec.ts` (a hook's time runs out), `pairs.spec.ts`, and stories whose log has `no_word` or a clip "not
  taken": the stand-ins for voice and recognizer have 1.5 s. Look at `uptime` first, then at the first failure only: stories of a file share their agents.
- A story run that is stopped from outside leaves its agents and their terminals behind, and a Mac has 511 terminals: let it end by itself, or end what it started.
- The net: `npx tsx src/chief/brain/testing/net.ts --out <file>`, about seven minutes with half a Mac's cores. 1,890 made-up sentences, English and Vietnamese
  (`netWords.ts`), each said in six situations with a model that does nothing and one that takes everything for a yes, and "Yes.", "No." or an order behind each:
  56,700 rows of what went to whom and what was said, and a list by kind of what looks like a word nobody meant, to be read by eye. `--against <file>` prints what is
  not as at an earlier commit. It is no gate. The first one, of 1,882 other sentences, is not in the repository.

## How to change something here without sending what nobody meant
1. Compare the reader before and after over a long list of sentences: the old file beside the new one, every exported function, print what differs. Twenty seconds.
2. For anything new that sends, write forty sentences that begin the same and must send nothing: another time, a reason, a condition, a doubt, words to a colleague.
3. Play them twice: with code alone, and with a model that calls `decide` with yes for everything (`meddles` in `initiative.spec.ts`).
4. Say a bare "Yes." after each. What Chief asked back last is what that yes is to.

## Open, the worst first
2. **Mended: a tap on a row said all of it.** It says the question alone now (`tappedSaid` in `sound.ts`, eight words at most as `stiff` holds every
   question), with the topic before it where it names nothing (with no topic, the sentence that says what it is about), and what stood before it on "tell me more" (`talk/byCode.ts`). An idea stays whole.
3. **Mended in part: a yes and a time.** Where the question names a time and their yes names another, it is said back first (`strays` in
   `talk/byCode.ts`).
6. **A name of six letters or more is still found by its letters anywhere in a sentence**: "bacon" is one called Beacon. `mentioned` in `names.ts`, wanted so.
7. **The net's list is to be read by eye** (`brain/testing/net.ts`, above): run it before and after a change to what is sent, and read what differs.

## Measured, and dropped
- A list of the words that may follow a yes ("not", "keep", "if"): 17 of 165 sentences gave an idea away ("Yes, but not now."). Only what is surely a limit passes.
- A yes known by its first word: "Yes. " before each of the 1,882 sent 184, among them words to a colleague.
- A question known by its first word: "When the tests pass." is an answer.
- Two recordings joined because they came close together: the same words come twice, once at the pause and once whole.
- A name by its sound wherever a name may stand: 186 pairs of an everyday word and a short name were taken for the agent. Now only where somebody is told or asked
  something, or does what only somebody does.
- `speaking: true` as "they are speaking": it says that the microphone is open. The Pro knows whether they have begun, and refuses a clip then.
- The rest of an answer that says "Sent." where nothing went: what follows is built on it. It is asked for once more, and then there is no answer.
- Asking the model whether they mean an agent that code has found by its whole name: they are asked twice.
- A longer wait after "Yes, but": after three seconds what they answered is said back, and what they add still belongs to it.
