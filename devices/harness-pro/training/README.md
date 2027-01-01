# Chief's training

How a model of each person's own learns what they decide, and answers for them ([what it is for](../docs/decision-model.md)): a LoRA adapter for
each person on an open Qwen, made with Hugging Face TRL and PEFT. In no Harness build. Chief sends each person's calls by itself
(`cli/src/chief/decide/trainer.ts`), so nobody runs a night by hand.

**Up to a few hundred calls nothing was ever better than recalling. With more than a thousand a model of their own is**
([on one person's calls](#with-many-calls)).

```sh
./setup.sh                                          # once: all it installs is in home/. As root, where it is to serve
home/venv/bin/python sweep.py quick                 # does it all work here
sudo ./service.sh gpu-2                             # one more GPU server: from now on it learns people's calls and answers with their own models
home/venv/bin/python score.py decisions.jsonl       # how often Chief's own pick is their call; needs no card
home/venv/bin/python dataset.py decisions.jsonl     # how many there are, and how they divide
```

One night alone, by hand: `home/venv/bin/python nightly.py people/kim --zone Asia/Tokyo < decisions.jsonl`.
`--zone` is where the person lives: a habit of a Friday is one of their Fridays, and the log's times are UTC.

## A night

1. The decisions come in on standard input. The run works on a copy in the person's folder, which only its owner can open,
   and removes it when it ends, also when it fails or is stopped. The model is on the disk, and nothing is fetched.
2. The newest two fifths of the calls that they made without having heard Chief's pick judge it, a thousand at most, and all since the first of these is held out.
   What they decided after they had heard Chief's pick is learned from, and judges nobody. What they decided in a way of their own, with none of the options, is
   learned from and held out like the rest, and judges nobody either: no pick can be right about it. Under 40 that judge (100 calls) it says "not enough yet" and trains nothing.
3. It trains an adapter on all of the rest, each shown once (up to three times where there are few), and asks
   for the held-out calls: that one, and recalling: Chief's own pick where it was made with past calls beside it, else the
   untrained model with the same. Each is asked as Chief asks it, with what they had decided before that call in front, held-out calls too: twelve minutes more for
   a thousand. Beside them stands what needs no model: what the agent proposes, always the first, the most
   common.
4. Training is used where it had more of those calls right than recalling. The others only say what it is worth. What is used is
   then trained the same way once more, on all their calls: the newest say most of what they are like now. The one that was judged is not kept.
5. It prints one line, "recalled 20, trained 26 of the same 40 calls (6 to 0, p 0.03): trained is used", and writes its
   numbers to `runs.jsonl`, also how it did on the held-out calls that they made after they heard Chief's pick (`seen`),
   and on those where they went against what the agent proposed (`against`), all of calls with an option. None of their words are in either. The same decisions again are "nothing new".

One night at a time on a card, two hours and a minute more for every 40 calls, eight hours at most, one adapter a person, 160 MB. First comes who never
had one, then whose last one is longest ago: nobody has more of the cards than others, however often they send. One that is cut off by a restart is begun again, once.

## When Chief asks

`serve.py` keeps the base on the first card and answers for each person with their adapter, as long as their last night says that
trained is used. Each further card learns from the calls that people send, for one person at a time. That takes
two cards of 24 GB, or one of 48 that does both: one alone with less than 40 does not start, and says so.
Only one runs for each name: a second one ends at once with `gpu-1 runs already`, and touches nothing.
The calls are gone from there once it has learned. It listens to nobody: it asks the Harness server for its work, by a key of its
own, and knows a person by an id alone ([how, and how there can be more of
them](../docs/decision-model.md#where-it-learns-any-number-of-gpu-servers)). A question comes once for each order of its
options, all at once, and the card reads one order after the other, and what stands before them all once: four orders took 0.73 s and 0.5 GB on a 4090, read together 1.71 s and 1.9 GB. The first after a new adapter takes
longer than the 5 s Chief gives it, and recalling's pick stands for that one. What waited 5 s for the card is read for nobody. Nothing asked is kept or logged. The answer is `{"letters": …}`. Five orders with nothing before them took 140 ms. Asked so, by
Chief's own code (`cli/src/chief/decide/own.ts`), it chose as in the test before on 177 of 178 calls: all but that first one,
which a start now asks itself. One question at a time for each person, 26 orders at most, 17,000 letters in one and 60,000 in all, what stands before them all counted once.

Whose Chief has not asked for thirty days is forgotten, and whose calls no night could read 14 days after anything in their folder last changed.

What goes between Chief and here goes through Harness's server. Where that changes it is released first, then these files on every GPU
server (`systemctl restart chief-decide`), then the computers: each may then send what the next one takes.

A card that learns has twenty hours a day for people's nights, and each person counts with the minutes of their last one, half an hour
at least and two hours at most: that is the room a server says it has. One more card, or one more server, is all there is to do for more people.

## What the model is asked

Kind, day and hour, question, options, what the agent itself proposes, facts and what Chief said, as they stood before the
person answered. It answers with one letter, once for each order of the options, and what is likeliest over all of them is
its answer: where an option stands says nothing. Behind the options stands one that is ours, `OWN_WAY`: "None of these: something of their own". It
turns with the others, is the letter to learn where they went a way of their own, and is never the answer; how sure an answer is, is its share of all, this one
among them. So a question has 25 options at most. `dataset.py` lists the fields that go in, so a field added to a decision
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

These were measured with each past call told whole, over several lines. Since 31 December 2026 each is one line (`dataset.py` `told`), the 12 nearest and the last five of
the same six hours, and the person's own model is asked with them too. On 448 calls that nothing was chosen by, 318 with an option and 130 in a way of their own, the same adapter:

| Asked | right of 318 | saw of the 64 where they chose otherwise than the agent | log-loss of all 448 |
|---|---|---|---|
| With none | 242 | 9 | 1.150 |
| With the 12 nearest | 246 | 18 | 1.044 |
| With these and their last five | **248** | **20** (12 to 1, p 0.003) | **1.025** (0.126 less, 0.088 to 0.167) |

So it was measured with each order read whole. As a GPU server reads it, what they share once, 3 of the 448 picks are others: 247 right, and 19 of the 64. A question
took 0.55 s there, three to five orders, and 0.13 s to find what is alike among 4,102 past calls.

It is not taught with them: taught so it is no better (112 of 144 to 111, 12 of 30 to 13), and a step takes four times as long. Chief's own model has as many right with
the short lines as with the 16 told whole (243 to 245 of 318, 10 to 12, p 0.83), and sees more of the others (12 to 9 of 64).

What they type to their agents each day has to be among them soon (`cli/src/chief/decide/past.ts`). On the same 448, with the last three days left out but for one in four, which is
what Chief itself had opened:

| Read | Chief's model: right of 318, and of the 64 | their own model |
|---|---|---|
| at once | 240, 12 | 247, 19 |
| five minutes later | 237, 8 | 248, 18 |
| twenty minutes later | 240, 11 | |
| an hour later | 233, 7 | |
| not for three days | 234, 6 | 244, 15 (log-loss 0.025 more, 0.005 to 0.043) |
| not for thirty | | 246, 18 (0.039 more, 0.020 to 0.056) |

What they wrote last to any of their agents, whether it settled something or not, does nothing for their own model: with the last ten messages of six hours in front as well it had 248
right in place of 246 (5 to 3) and tells no better where they go along (0.702 to 0.705). Chief's model is surer with them (log-loss 0.170 less, 0.077 to 0.253) and has 243 in place of 240;
which ten, and how much of each, is the same. With the end of what the agent wrote it is worse (243, and 14 of the 64 in place of 18). So neither is shown (2027-01-01).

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

### What they answered in a way of their own

Of the 6,493 answers of theirs that settle something 2,439 took an option. The others were left out of all that is above, and a model that never sees them believes
that people always take one of the options. Learned from and asked with `OWN_WAY` behind the options (2026-12-31), two models, 1,607 calls that neither had seen:

| | 780 calls | 827 calls |
|---|---|---|
| Which option, where they took one | 397 of 507 | 411 of 500 |
| What the agent had proposed, and they went along with in their own words | 89 of 93 | 108 of 115 |

Learned twice, once with the end of what the agent wrote beside it, it is the same: 397 and 403.

What it is taught with does not change which option it picks. Of 144 calls that nothing was chosen by the agent's own proposal was right in 96, and the model in 104 to 112 in each of 14
ways: their calls alone, with their past beside each, with the talk beside each, the older ones read anew until three readings agreed, alone or on top, the words of 12,983 answers
first, and a second lesson in whether they let a question go by. That lesson tells little: taught with what became of some 2,000 questions, it told those where going along with the
agent was fine from the others 62 to 66 times in 100, and 67 with all else that is known of them (50 is a coin) (2027-01-01).

How sure it is decides nothing: Auto has no bar, as one does not find the calls they mind and only makes everything fewer ([What Auto takes](#what-auto-takes)). Where it finds it likelier
that they want none of the options, it is theirs.

What they want in place of the options is not guessed: their own words were right in 11 of 136, and options written by a model that knows their past calls held what
they wanted in 39 of 168, those of one that knows nothing of them in 36. Nor does it help to learn how they write: a 9B taught with 12,983 of their
answers sounds like them, and said what they then did in 1 of 47, in 8 with the best of eight tries. Taught with the words of 532 answers of their own way it said it in 2 or 3,
and Qwen4 with their past calls in 6, with all that they had told their other agents that day in 7, with 76 habits written from those 532 in 7. Two in three of the 47 were a
new thought, or something that only they knew (2027-01-01).

`made_up.py --elsewhere` writes the decisions of somebody who never takes an option with one kind of thing.

### What Auto takes

898 of the 1,607 are left to the person by their kind or a plain word (`decide/final.ts`), and 254 of the other 709 as the model says "ask". 455 small ones are left,
28 in 100 of all. Where the pick was not what they said, Qwen4 read, with thought, what they wrote: whether they would have minded that the agent went ahead (turned
it down, wanted another thing, or had it stopped), only wanted to see or change a part first, or would have been content with it.

| Auto says yes to a small thing where the pick is the agent's own and | of all calls | just what they said | not what they said, and fine to them | they would have minded | see or change a part first |
|---|---|---|---|---|---|
| nine in ten hold | 1 in 100 (19 of 780, none of 827) | 0.84 | 0.00 | 0.05 | 0.11 |
| eight in ten hold | 2 in 100 (32, none) | 0.72 | 0.04 | 0.12 | 0.12 |
| three in four hold | 12 in 100 (71, 117) | 0.75 | 0.02 | 0.18 | 0.05 |
| nothing else, as it is built | 26 in 100 (172, 238) | 0.63 | 0.06 | 0.19 | 0.12 |

Which small thing they would have minded can hardly be told beforehand: how sure their own model is tells two of them apart 61 and 57 times in 100 (50 is a coin),
Qwen4 with thought, the agent's whole message and the 16 nearest past answers 49 and 52, a score learned from eleven things known of the call 57 and 56. It is no
matter of a larger model. Nor does it help to leave to them all that is laid before them to judge (a design, a plan, a text): on 1,431 questions of one person Auto then took 269 and not
476, and 86 in 100 of those were fine with them where 85 had been; with all that is a matter of taste left out as well it took 53. How long ago they had written to the agent,
how many questions its message had and how long it was looked good on one half of the questions, and did nothing on the other (2027-01-01).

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
