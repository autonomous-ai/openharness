# Chief: what it knows, what it brings, what it thinks up

For whoever takes over Listen (`cli/src/chief/listen/`), Think and Ideas (`cli/src/chief/brain/`). What is said and sent is on
[another page](chief-brain.md). The behavior is in [chief.md](chief.md), "Chief's process": where this page differs, that one is right.

## Where things are

| Question | Files |
|---|---|
| What did an agent write, and whose words is a prompt? | `listen/reader.ts`, `history.ts` (what it tells between two calls), `authors.ts`, `again.ts` |
| Are they at their desk? | `listen/presence.ts` |
| Does this need the person? | `brain/look.ts` with `prompts/think-look.md`, `lookBook.ts` (looks outlive a restart), `check.ts`, `unseen.ts` |
| How does it sound, and where does it stand in the list? | `brain/sound.ts`, `about.ts`, `list.ts` |
| Does it still wait? | `brain/waits.ts`, `still.ts`, `letgo.ts` |
| What would they choose? | `brain/better.ts`, `recall.ts`, `past.ts`; `own.ts` is [not yours](chief-start.md#the-decision-model-is-not-yours) |
| What does Chief know of the whole? | `brain/think.ts`, `page.ts`, `notes.ts`; `holds.ts` (a line that is over), `passing.ts` and `going.ts` (how it is said) |
| What is worth beginning? | `brain/ideas.ts` with `prompts/ideas.md`, `ideas-check.md`; `initiative.ts` once an idea is open |
| When does Chief speak by itself? | `brain/opening.ts` |

What must stay so: a look brings something only for a reason it can name and with words that are in a message. Two looks have to agree. What the agent's
text tells Chief to do is taken out before a model reads it. A question closes because it was answered, never because nobody spoke of it. An idea goes to
an agent only with the order whose substance the person heard.

## How to tell better from worse

The specs hold the code. A prompt or a model is judged on the real one, in `cli`, with a key file; nothing is sent and nothing kept.

| What | Command (`npx tsx src/chief/brain/testing/…`) | It took |
|---|---|---|
| A look's prompt, quickly | `lookScore.ts` (12 calls), then `lookScore.ts --all` (51 moments, three looks each) | 1 min, 5 min |
| Whether a question still waits | `lookScore.ts --still` | 1 min |
| Think with its session and tools | `score.ts`, `score.ts --edges`, `score.ts --work` | 10 min |
| How a project is told aloud | `passingScore.ts` | 3 min |
| A day of your own, at speed | `replay.ts ~/.harness/cli/data/chief/<you>/ --since 6h` | long; it prints your agents' words, so keep it to yourself |

- The server that runs Qwen4 is shared. At more than eight short calls at once everybody waits, the Chief on your desk first (`CHIEF_SCORE_CALLS`).
- One run proves nothing where two prompts are close. Three did not always agree on the same case.
- `harness chief watch` shows each step as it happens, with what the model was given. Most of what we mended was found there, not by a score.

## Open, the worst first

1. **"Is it ready?" without a name.** With several agents at work it answers about one of them, and not always the one they mean. `about.ts` knows what
   was spoken of last; what they asked an agent for themselves in the last hour should count for more. I would ask back when two fit.
2. **What Chief does not know of itself**: "how fast do you answer?", "which voice is that?", "what's new on my Pro?" get something vague from the model.
   Only the questions in `opening.ts` (`ITS_OWN`, `WHATS_NEW`) have a fixed answer. `WHATS_NEW` is written anew with each release.
3. **An answer that is not said.** Each sentence is held against what the model was told (`borne.ts`), and in some runs one to four of 46 right
   answers were taken for made up; then they hear the bare fact. Compare before you loosen it: without it, wrong ones are said as surely as right ones.
4. **"Half twelve"** is read as 11:30 and meant as 12:30 by the English (`time.ts`).
5. **A talk they tapped shut** is quiet for as long as any other. I would leave them alone for longer after that (`opening.ts`).
6. **Ideas need the page to be good.** They see the notes alone: what Think has left out cannot become one. Read the page before you change the prompt.
7. **DECISIONS after a long night** can hold twenty. The order is right (`list.ts`), but nobody goes through twenty. Several of one project could be one talk.

## Measured, and dropped

- **One look instead of two that agree**: twice as fast, and it brought what needed nobody.
- **A look at each message of a busy agent**: it finds nothing that the end of the turn does not, but for a question on the way, and that one is looked for.
- **"Going in circles" by counting the same call**: eight times the same call is how an agent waits. Of 41 such looks in two days two were brought, both
  wrong. It counts now only where the agent itself says that the same thing failed again.
- **Asking a model what would go wrong without the person**: it makes something up. Ask what the message says.
- **"40 words at most" in a prompt**: Qwen4 counts, argues with itself and runs out of time. Let code measure, and ask for three versions.
- **Thought before each of Chief's own picks**: right in 521 of 678 past calls and 20 to 60 s. One word with its probabilities: 523, at once.
- **Thought before each answer in a talk**: 5.4 s to the first sentence instead of 2.8, and no better. With tools offered, a plain question was answered
  with its thoughts first in 29 of 45: so one who only wants to know something is answered with no tool at all (`door.ts`).
- **Qwen4 for the talk and the ideas**: on 20 questions of a real morning DeepSeek's Flash had more right, in 1.6 s instead of 3.1. Of 16 ideas of Qwen4's
  none was worth a minute.
- **An idea thought up and looked up in one step**: it searched 45 times for things that were long mended. First ten ideas with no tool, then the looks.
- **Closing a question because its agent works on**: agents ask and go on. It lost three real questions within a minute.
- **A thinking budget under 1,024 tokens**: Qwen4's server refuses it.
