# Chief's training

**Chief uses recalling: their past calls beside the question, given to the model it has anyway.** No trained model was ever
right more often, neither on one person's 51 calls nor on made-up people with 35 to 560 ([both tables](#past-calls-beside-the-question)),
and it needs no server: so build none for one. This folder is what says so, and what would say when that changes.

What Chief's pick is made with, for one person: by their past calls beside the question from the first day, and by a model
of their own once that is right more often. The model learns from the decisions they made with
[Chief](../docs/chief.md#learning): a LoRA adapter for each person on an open Qwen, made with Hugging Face TRL and PEFT. In
no Harness build.

```sh
./setup.sh                                          # once: all it installs is in home/
home/venv/bin/python sweep.py quick                 # does it all work here
home/venv/bin/python nightly.py people/kim --zone Asia/Tokyo < decisions.jsonl
home/venv/bin/python score.py decisions.jsonl       # how often Chief's own pick is their call; needs no card
home/venv/bin/python dataset.py decisions.jsonl     # how many there are, and how they divide
```

From the person's own computer, `./night.sh root@server:/path/to/training` does a night there: their decisions go over ssh,
the line comes back and is kept in `night.log` beside them, and the decisions are removed there, also when it fails, is
stopped or is killed.

`--zone` is where the person lives: a habit of a Friday is one of their Fridays, and the log's times are UTC.

## A night

1. The decisions come in on standard input. The run works on a copy in the person's folder, which only its owner can open,
   and removes it when it ends, also when it fails or is stopped. It has no way out to the network.
2. The newest fifth of their calls is held out. Under 20 of those (100 calls) it says "not enough yet" and trains nothing.
3. It trains a new adapter on the newest 400 of the rest, and asks for the held-out calls: that one, the best from before,
   and recalling: Chief's own pick where it was made with past calls beside it, else the untrained model with the same.
4. The best that was trained is kept. It is used only when it had more of those calls right than recalling, by the paired
   test (p 0.05 or less): recalling needs no server, and knows a call the moment it is made.
5. It prints one line, "recalled 20, trained 26 of the same 40 calls (6 to 0, p 0.03): trained is used", and writes its
   numbers to `runs.jsonl`. None of their words are in either. The same decisions again are "nothing new".

One night at a time on a computer, three hours at most, one adapter a person.

## What the model is asked

Kind, day and hour, question, options, facts and what Chief said, as they stood before the person answered. It answers with
one letter. `dataset.py` lists the fields that go in, so a field added to a decision later stays out until someone puts it
in. Chief's `pick` stays out: shown it, the model would copy it. The tests change every other field and compare the prompts,
and let a simple reader look for the answer in them where a coin decided it.

## Which model

| | Where it trains | |
|---|---|---|
| Qwen3.8 27B | A Mac Studio of 192 GB, in 16 bits: 31 minutes for 160 decisions, 93 GB. | What a Mac uses. |
| Qwen3.5 9B | A card of 24 GB, in 16 bits. | What such a card uses. |
| Qwen4 35B A3B, which Chief runs | Not with TRL, PEFT and bitsandbytes on 24 GB: bitsandbytes makes [linear layers](https://github.com/huggingface/transformers/blob/v5.27.1/src/transformers/integrations/bitsandbytes.py) small, and its experts are not among them: 64 GB. [Unsloth](https://unsloth.ai/docs/models/qwen4/train) trains it there by moving layers in and out. | No SGLang release serves its adapter: 1.0.1 stops on one, [mended](https://github.com/sgl-project/sglang/pull/59505) on 26 December. When one does, it is the one to try. |

In 16 bits where it fits: Unsloth [advises against](https://unsloth.ai/docs/models/qwen3.5/fine-tune) 4 bits for Qwen3.5. PyTorch is
the last built for CUDA 12.6, which runs on any NVIDIA driver from 525; PyPI's own needs 580.

## Which method

SFT: the model is shown the person's letter. The answer is one letter that is known, so there is nothing to explore: GRPO
guesses at it and is told right or wrong, the same lesson with noise in it, and DPO only learns that one letter beats
another. On the smallest Qwen (0.8B), 160 made-up decisions, each shown three times, 40 held out, 20 of them right before:

| | Right after | Minutes on a Mac |
|---|---|---|
| SFT | 32 and 33, in two runs | 2 |
| DPO | 32 at a tenth of SFT's learning rate, 27 at a quarter; at SFT's own, none learned | 7 |

They learn as much; SFT is the quicker one, and asks for no rate of its own.

## Past calls beside the question

It learns nothing: a large model is asked the same question with the person's own past calls beside it, each with what they
chose and said. A question is shown only what was answered before it was opened. On 51 of one person's real calls, held out
at three earlier moments of 133 (2026-12-29):

| | Right | Only it, to only Chief's pick |
|---|---|---|
| Chief's pick, as its looks make it | 24 | |
| Chief's model, asked alone | 22 | |
| Chief's model, with the 16 nearest | **35** | 14 to 3, p 0.01 |
| Chief's model, with all of them | 34 | |
| Qwen3.5 9B, with the 16 nearest | 32 | 13 to 5, p 0.10 |
| Qwen3.5 4B, trained | 32 | 12 to 4, p 0.08 |
| Qwen3.8 27B in 4 bits, trained | 33 | 14 to 5, p 0.06 |

Held against each other on those 51, the best trained one and the 9B with the 16 nearest are alike: 4 calls that only the
one had right, and 3 that only the other (p 1.00). On made-up people (three, 200 calls held out of each, Qwen3.5 4B,
right of 600; asked alone 308) recalling is ahead at every size:

| Past calls | 35 | 70 | 140 | 280 | 560 |
|---|---|---|---|---|---|
| The 16 nearest beside it | 344 | 347 | 345 | 355 | 362 |
| All of them beside it | 345 | 333 | 335 | 325 | 321 |
| Trained on them | 301 | 284 | 327 | 323 | 332 |

Nothing has to be trained up to there, and 35 to 70 past calls give most of what more would.

So recalling is what Chief does (`cli/src/chief/brain/recall.ts`; `test_recall.py` and `recall.spec.ts` hold the two to the same
words). `recall.py` measures it: Chief's own model on the relay, or with `--here` this computer's.

## What they ask for with it

`wants.py` learns what a person changes in what they take ("yes, but run the tests first"), as a sentence Chief can say when
it brings the next one. For each kind of question the model says in a few words what each past answer asked for on top of
its option, and whether the others asked for the same. Code counts: something is usual only where they asked for it at least
four times and in half of the past answers of that kind. It is then held against what they said to later ones, which nothing
that chose it had seen. It prints sentences about the person: they are for that person, and for no log, commit or message.

A 9B on two made-up people, who each ask for something 7 times in 10 with three kinds of question: of the five habits that
came up often enough it found four, and nothing that was not so. What it would have said was right 23 of 35 times on later
calls; they really asked for it 24 times.

| | Before | Then |
|---|---|---|
| One, release: "wait for tests first" | 34 of 47 | 8 of 10 |
| One, delete: "hold on to a backup" | 9 of 13 | 4 of 5 |
| The other, release: "wait for test run first" | 39 of 57 | 10 of 18 |
| The other, delete: "keep a copy for a week" | 6 of 9 | 1 of 2 |
| The most usual of all, said each time | | 18 of 60 |

## Comparing

`sweep.py` holds one thing against another on every card at once: `sizes`, `methods`, `rates`, and `calls`, from how many
on learning beats recalling. It does so on made-up people, with 200 calls held out of each; and `sizes` on a person's own,
as their log stood at three earlier moments, which leaves the newest fifth to be judged by once. Beside each way stands how
many calls only it had right, and how many only Chief's pick, with how often luck alone does as much (the exact sign test).

Few calls prove little. Where one way is truly right 65% of the time and Chief's pick 47%, that test shows it (p under 0.05)
on 26 calls 1 time in 4, on 51 half of the time, on 77 3 times in 4, and on 150 nearly always.
