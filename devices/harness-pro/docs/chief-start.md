# Taking over Chief: start here

Chief is the chief of staff on a Harness Pro. It reads what all your agents write, speaks up when one needs you, passes on what you
decide, and now and then has an idea of its own. You talk to it, it talks to you.

Everything is on one branch, `dee/harness-pro-chief`. It is an internal test: nothing here is released, and there is no pull request yet.

## In the first hour: have it on your own Pro

1. You need a Harness Pro on your Mac's cable, Claude Code, npm, Apple's command line tools, a firmware image (`harness_pro.bin`, or
   [build it](../README.md#build)) and **a relay key of your own** in `~/.config/harness/pro-relay.key`: `{"key":"…","url":"https://…"}`, then
   `chmod 600`. Never use another tester's key, and never commit one: this repository is public.
2. `git clone https://github.com/autonomous-ai/openharness && cd openharness && git checkout dee/harness-pro-chief`
3. `devices/harness-pro/scripts/chief-try.sh --firmware harness_pro.bin`. It says in a line what is missing before it changes anything. Your
   agents keep running. `devices/harness-pro/scripts/chief-leave.sh` puts the released versions back.
4. Tap the light and ask "What's going on?". Then do nothing: it speaks up when one of your agents needs you.
5. `harness chief watch` opens a page that shows what it heard, thought, said and sent, step by step. This is where you find out why it said
   something.

## In the first day: how it works

Read in this order: [chief.md](chief.md) up to "What code decides, never the model", then `cli/src/chief/types.ts`, then the rest of chief.md
where you need it. It is the contract: a change of behavior changes it in the same commit.

| Part | Where | What to know |
|---|---|---|
| Listen | `cli/src/chief/listen/` | reads every agent on every computer, takes keys out, asks no model |
| Think | `cli/src/chief/brain/think.ts`, `look.ts`, `check.ts`, `waits.ts` | keeps the notes, on our own Qwen4. Three looks at a message, two have to agree before it is brought |
| Talk | `cli/src/chief/brain/talk.ts`, `brief.ts`, `heard.ts`, `deliver.ts`, `door.ts` | the only one that speaks to the person. DeepSeek, with Qwen4 in its place where it is down |
| Ideas | `cli/src/chief/brain/ideas.ts`, `initiative.ts` | thinks up something new every two hours, from the notes alone |
| When it speaks up | `cli/src/chief/brain/opening.ts` | what is worth it, when, and when never |
| What the model is told | `cli/src/chief/brain/prompts/` | plain text, one file each |
| The Pro | `devices/harness-pro/firmware/main/pod/` | the light, the lists, microphone and speaker |
| The cable, voice in and out, delivery to an agent | `cli/src/cable/chief*.ts`, `cli/src/services/devices.ts` | "Sent" is said only once the agent took the words |
| A model of a person's own decisions | `devices/harness-pro/training/` | TRL, LoRA on Qwen3.5 9B. About 600 past decisions give the full gain |

One rule stands above the rest: **no agent ever gets something the person did not say.** Code holds it, not the model. In doubt Chief asks.

## Before you push

| What | How | Time |
|---|---|---|
| Specs | `cd cli && npx vitest run src/chief src/cable src/devices` | 2 min |
| Stories, end to end, with models that answer from a script | `cd cli && npm run bundle && npm run test:e2e -- e2e/chiefTalk.e2e.ts`, and the others `e2e/chief*.e2e.ts` | all of them long: the ones of your part first |
| The firmware on your computer, no board needed | `devices/harness-pro/firmware/test/test_pro_sim.sh`, and `real_cable.sh` for both ends of the wire | minutes |
| How good it is, on the real models (needs a key) | `cd cli && npx tsx src/chief/brain/testing/talkScore.ts --all`, `lookScore.ts --all`, `lookScore.ts --still` | 1 to 5 min |

What a real talk got wrong becomes a story or a scored case first, with made-up names and words, and then it is mended. Real sentences, names
and keys of anybody never go into the repository.

## What is open

- **Before it is anybody's but ours:** the server's part ([Behind the sign-in](chief.md#behind-the-sign-in)) is written and not deployed, and has
  Qwen4 alone; a first start that asks for consent is not built; Windows is not proven; the branch has to go through a pull request.
- **Two Pros within earshot:** one Chief can take the other's person for its own while both are in a talk at the same moment.
- **Heard wrong:** in a loud office the transcriber makes other words of what was said. Chief asks back, and still not always the right thing.
- **Nightly training** of the personal model runs by hand.

Chief itself can tell you more: ask it. And what annoys you in the first hour is worth more than this page, so write it down.
