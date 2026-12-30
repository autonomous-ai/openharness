# Chief's training

What Chief's pick is made with, for one person: by their past calls beside the question from the first day (recalling, which
needs no server), and by a model of their own once that is right more often. The model learns from
[their decisions](../docs/chief.md#learning), those they made with Chief and those from before: a LoRA adapter for each person
on an open Qwen, made with Hugging Face TRL and PEFT. In no Harness build.

**Up to a few hundred calls nothing was ever better than recalling. With more than a thousand a model of their own is**
([on one person's calls](#with-many-calls)).

```sh
./setup.sh                                          # once: all it installs is in home/
home/venv/bin/python sweep.py quick                 # does it all work here
home/venv/bin/python nightly.py people/kim --zone Asia/Tokyo < decisions.jsonl
home/venv/bin/python serve.py                       # answers Chief, for each person with their own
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
2. The newest two fifths of their calls are held out. Under 40 of those (100 calls) it says "not enough yet" and trains
   nothing.
3. It trains an adapter on the newest 2,500 of the rest, each shown once (up to three times where there are few), and asks
   for the held-out calls: that one, and recalling: Chief's own pick where it was made with past calls beside it, else the
   untrained model with the same. Beside them stands what needs no model: what the agent proposes, always the first, the most
   common.
4. Training is used only where it had more of those calls right than recalling, by the paired test (p 0.05 or less), and
   more than each of the others: recalling needs no server, and knows a call the moment it is made. What is used is then
   trained the same way once more, on all their calls: the newest say most of what they are like now.
5. It prints one line, "recalled 20, trained 26 of the same 40 calls (6 to 0, p 0.03): trained is used", and writes its
   numbers to `runs.jsonl`. None of their words are in either. The same decisions again are "nothing new".

A gain of 3 in 100, which is what a model of their own had with many calls, that test sees 4 times in 5 with 1,000 calls
held out, and every other time with 500: so two fifths, and not one.

One night at a time on a computer, five hours at most, one adapter a person.

## When Chief asks

`serve.py` keeps the base on a card and answers for each person with their adapter, as long as their last night says that
trained is used. It knows them by their key alone, `people/<theirs>/key`, which it makes. It listens on its own computer only;
a tester's computer reaches it through ssh, `ssh -N -L 51840:127.0.0.1:51840 server`, with `"own": {"key": "…", "url":
"http://127.0.0.1:51840"}` in their [key file](../docs/chief.md#trying-it). A question is asked once for each order of its
options, all at once, and answered in 0.3 s (a 4090 at the other end of the tunnel). The first after a new adapter takes
longer than the 5 s Chief gives it, and recalling's pick stands for that one. Nothing asked is kept or logged. Asked so, by
Chief's own code (`cli/src/chief/decide/own.ts`), it chose as in the test before on 177 of 178 calls: all but that first one,
which a start now asks itself.

## What the model is asked

Kind, day and hour, question, options, what the agent itself proposes, facts and what Chief said, as they stood before the
person answered. It answers with one letter, once for each order of the options, and what is likeliest over all of them is
its answer: where an option stands says nothing. `dataset.py` lists the fields that go in, so a field added to a decision
later stays out until someone puts it in. Chief's `pick` stays out: shown it, the model would copy it. The tests change every
other field and compare the prompts, and let a simple reader look for the answer in them where a coin decided it.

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

Nothing has to be trained up to there, and 35 to 70 past calls give most of what more would. So recalling is what Chief does
from the first day, and wherever a person's own model does not answer (`cli/src/chief/decide/recall.ts`; `test_recall.py` and
`recall.spec.ts` hold the two to the same words). `recall.py` measures it: Chief's own model on the relay, or with `--here`
this computer's.

### With many calls

One person's calls from May to December 2026, read out of what they had typed to their agents (2026-12-30). The training was
chosen by 507 of them. Then it was asked, once, for calls that had chosen nothing: the 500 before those, by one that learned
from the 1,295 before them, and the newest 178, by one that learned from the 2,261 before.

| | The 507 | The 500 | The newest 178 | Both of these, 678 | There only trained had right, to only it |
|---|---|---|---|---|---|
| Trained, Qwen3.5 9B | 395 | 412 | 131 | **543** | |
| Chief's model, with the 16 nearest | 389 | 399 | 124 | 523 | 35 to 15, p 0.007 |
| Chief's pick as it was until then | | 396 | 125 | 521 | 44 to 22, p 0.009 |
| Qwen3.5 9B, with the 16 nearest | 384 | 395 | 118 | 513 | 47 to 17, p 0.0002 |
| What the agent proposes, always | 379 | 396 | 117 | 513 | 45 to 15, p 0.0001 |
| The first option, always | 296 | 301 | 95 | 396 | 173 to 26 |

They go along with what the agent proposes three times in four, so that is what a pick has to beat. Of the 154 times they did
not, the trained one saw 39 coming.

How many calls it takes: the 507 and the 500 again, 1,007 together, each time learned from only the newest so many before them.

| Learned from | 150 | 300 | 600 | All there were, 1,295 and 1,795 |
|---|---|---|---|---|
| Trained | 789 | 793 | 805 | 807 |
| Qwen3.5 9B, with the 16 nearest of the same | 781 | 780 | 783 | 779 |
| Only trained had right, to only the other | 38 to 30 | 51 to 38 | 55 to 33 | 56 to 28 |
| p | 0.40 | 0.20 | 0.02 | 0.003 |

The night that made the one in use now (`nightly.py`, all 2,439): recalled 742, trained 769 of the same 975 calls, 64 to 37, p 0.01.

On the 507 two runs of the same training differ by up to 4. By that measure none of this changed anything:

- each call shown three times (395) in place of once (399), or at half the rate (398);
- a reward for their letter in place of the letter itself (394);
- the size: a 4B, the 9B and a 27B in 4 bits had 299, 303 and 302 of the same 353 right;
- what they had said to their agents just before, beside the question (389);
- each call learned twice, once with the end of what the agent wrote beside it (405, and 404 of the 500: 809 in place of 807);
- and with those two thousand more of their answers, to whatever an agent wrote, as "goes along" or "wants it otherwise" (403).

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
