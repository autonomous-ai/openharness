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
1. **An order behind a question, with no mark between them, can be lost.** "How many pages are there print it" and "is it tested open it" are answered, and nothing
   is done: about one in six of such sentences, English and Vietnamese. With any mark between them none is lost. `wantsAnswer` and `RUNS_ON` in `heard.ts`: a plain
   question is asked of the model with no tool. I would give it the tools wherever a verb of doing stands behind the question.
2. **A tap on a row says all of it.** They have just read the topic, and hear up to 20 words before they can answer. `words()` in `talk/says.ts`, called by `bring` from
   `touched` in `talk.ts`. I would say the question alone (`questionOf` in `sound.ts`, eight words at most by `stiff`), with the topic before it where it names
   nothing ("The new price page: put it up tonight?"), and what stood before it on "tell me more". Never `question` in place of `spoken`: a yes may mean the opposite
   of it. An idea stays whole, nobody can guess it. Tried on the last day: thirty lines, but 41 spec files and 17 stories put a question by a tap and wait for all of
   it, and in the first three files 15 specs were red. That is the work, so it is not in.
3. **A yes and a time, to a colleague, right after Chief has asked**, counts as the answer where nobody else was heard lately ("Yes, in five
   minutes."): by words it cannot be told from theirs to Chief, only by the voice or the room. Where the question names a time and theirs is
   another ("Yes, tomorrow at ten." to "open it tonight?"), it is said back first (`strays` in `talk/byCode.ts`).
4. **A no in unknown words closes an idea** when the model reads it as one ("No, the map first."). Nobody is told anything, and the idea is gone. `ideaGoes` in
   `deliver.ts`. I would ask back, as for a yes.
5. **"Yes, in spring", "yes, sounds good but wait"** to an idea get "Do it, yes?". Nothing goes, but it is clumsy: `saysOfIdea` in `initiative.ts` knows weeks and months,
   no seasons.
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
