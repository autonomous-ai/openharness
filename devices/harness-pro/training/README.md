# Chief's training

How a model of each person's own learns what they decide, and answers for them ([what it is for](../docs/decision-model.md)): a LoRA adapter for
each person on an open Qwen, made with Hugging Face TRL and PEFT. In no Harness build. Chief sends each person's calls by itself
(`cli/src/chief/decide/trainer.ts`), so nobody runs a night by hand.

**From some 150 calls on a model of their own is at least as good as recalling, and as a far larger model that is shown all they ever decided**
([on one person's calls](#on-one-persons-calls)).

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
3. It trains an adapter on all of the rest, each shown once (up to three times where there are few), and right behind each, where reading it gave a sentence of what they
   settled (`settles`), the same once more with that sentence to be said before the letter ([why](#the-sentence-before-the-letter)). It asks
   for the held-out calls: that one, and recalling: Chief's own pick where it was made with past calls beside it, else the
   untrained model with the same. Each is asked as Chief asks it, with what they had decided before that call in front, held-out calls too: twelve minutes more for
   a thousand. Beside them stands what needs no model: what the agent proposes, always the first, the most
   common.
4. Training is used where it had more of those calls right than recalling. The others only say what it is worth. What is used is
   then trained the same way once more, on all their calls: the newest say most of what they are like now. The one that was judged is not kept.
5. It prints one line, "recalled 20, trained 26 of the same 40 calls (6 to 0, p 0.03): trained is used", and writes its
   numbers to `runs.jsonl`, also how it did on the held-out calls that they made after they heard Chief's pick (`seen`),
   on those where they went against what the agent proposed (`against`), and how each way did on those that Chief had brought them (`brought`), which is what it is asked in the end: all of calls with an
   option. None of their words are in any. The same decisions again are "nothing new".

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
later stays out until someone puts it in. What they settled, in a sentence, is learned and never asked for. Chief's `pick` stays out: shown it, the model would copy it. The tests change every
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

These were measured with each past call told whole, over several lines. Each is one line now (`dataset.py` `told`), the 12 nearest and the last five of
the same six hours, and the person's own model is asked with them too, though it is not taught with them. What they share is read once by the card: 3 of 448 picks were others than with each order read
whole. A question took 0.55 s there, three to five orders, and 0.13 s to find what is alike among 4,102 past calls.

### On one person's calls

A model can learn no more than reading made of their words. Until 31 December 2026 single words of a model said whether an answer settled anything, and which option it was. Of 100 such calls out of old
sessions, drawn by lot and read again with a thought, 54 settle nothing. Of the other 46 they had gone along with the agent in 38 of 100, where it had been three in four: a no was hardly ever read. A
model that learned from 4,088 of those says what the agent proposes. So all that had been measured on them is gone from here, and old sessions are read with two thoughts
(`cli/src/chief/decide/read.ts`), as is what they type now.

What follows was asked for 138 calls of one person, of 29 December 2026 to 1 January 2027, each held against what they had written: 46 that Chief had brought them, and 92 that they wrote to an agent
themselves. In 106 they took an option, in 32 they went a way of their own. Learned from is what is older, 24 to 29 December, out of old sessions.

| | of the 106, the option they took | of all 138, where "none of these" may be it | log-loss of the 138 |
|---|---|---|---|
| What the agent proposes, and its first option where it proposes none | 62 | | |
| Qwen3.5 9B, nothing taught | 60 | 60 | 2.83 |
| Chief's model, what they decided before beside it (recalling) | 63 | 50 | 3.27 |
| The 9B, taught the letter of 152 calls | 66 | 66 | 1.37 |
| The 9B, taught the letter of 271 calls | 62 | 57 | 1.43 |
| **The 9B, taught the letter and the sentence of 152 calls** | 69 | 70 | 1.28 |
| **The 9B, taught the letter and the sentence of 271 calls** | 68 | 69 | 1.27 |
| The same, with what they decided before in front, as Chief asks it | 69 | 67 | 1.24 |
| The 9B, taught the letter and the sentence of 492 calls, of 91 sessions in 63 projects | 67 | 67 | 1.26 |
| **The same, with what they decided before in front, as Chief asks it** | **70** | 67 | 1.22 |
| Opus 5.6, all that they decided before and the whole talk beside it | 69 | 72 | |

So 152 calls teach it as much as 492: what is missing is not more of them. 70 against 62 is 10 to 2 (p 0.04), against recalling 10 to 3 (p 0.09). One that had learned from the oldest 202 alone was asked for
all that came after, 230 with an option, which had no part in choosing how it is taught:

| | right of the 230 | how far off among the options (log-loss) |
|---|---|---|
| What the agent proposes | 132 | |
| Taught the letter | 141 (13 to 4 against the proposal, p 0.05) | 1.13 |
| Taught the letter and the sentence | 143 (17 to 6, p 0.03) | 1.03 (0.05 to 0.15 less) |
| **The same, with what they decided before in front, as Chief asks it** | **149** (28 to 11, p 0.01) | **0.94** (0.03 to 0.15 less again) |
| And taught with that in front as well, which takes four times as long | 147 | 0.94 |

Most of what it gains is in what Chief brings them, 33 of 40 where the agent's own proposal has 27. Of what they write to an agent themselves it has 36 of 66 and the proposal 35, as most of that is that something
is to be otherwise, and Opus foresees it no better (38).

Three in ten are foreseen by nobody. Of the 106 the 9B and Opus are both right on 65 and both wrong on 32, and on 31 of these both name what the agent proposes: nothing that was written before shows that the
person goes another way. What is left to gain is to know which these are.

None of this gained more than two of them: rules written from their past calls in front, what they had written to that agent before, the end of what the agent wrote. Nor did this of the 230, where 149 are
right as it is: the sentence of what they settled in each past call, in place of their own words (150) or behind them (146), 24 past calls in place of 12 (147), or the mean
of asking with and without them (142).

Nor does it gain from all that they ever wrote to an agent: taught on 12,983 of their replies first and then on the calls it had 128 of 203 right, on the calls alone 136. Nor from several that learned
the same calls (125 of 186 by the mean of three, each alone 125 to 130), nor from being told whether the agent waits for them or goes on (336 of 502, without it 340), nor from counting the last layer
in 32 bits (another option in 1 of 492).

What they want in place of the options is not guessed: options written by a model that knows their past calls held it in 39 of 168, those of one that knows nothing of them in 36 (2026-12-31).

### When they step in

It does not foresee when a person steps in by themselves. Of 1,900 messages that agents had written in 201 sessions, 366 were followed by words that wanted it otherwise. Two halves with no session in both, each
foreseen by one that had learned from the other: it tells the two apart at 0.53 and 0.62, and with nothing learned at 0.51 and 0.55. Of the tenth of which it was surest 28 and 24 in 100 were such, where of all it
is 22 and 16: too little to tell anybody that an agent is about to go wrong.

### How far its confidence goes

The 492 calls split in two with no session in both, 264 of one session and 228 of 90 others, each half foreseen by one that had learned from the other half alone, and the 138 by the one that had learned from all
492: 630 calls of which it had seen nothing, 502 with an option. Asked as Chief asks it has 340 of them right, 68 in 100, and what the agent proposes 305, 61 in 100 (68 to 33, p 0.001); without past calls in
front 328. Of the 107 times that it says otherwise than the agent it was right 63 times, and 32 times they had gone along. Designs are the hardest (63 in 100, the agent's own 58), of the rest it has 70 and the
agent's own 62. Where an agent really waits for their word it has 131 of 185 and the agent's own 118 (27 to 14, p 0.06), so what it gains is not in the steps they take in by themselves alone.

Its share for what the agent proposes means what it says, for the 592 that had a proposal, in sixths:

| its share | 0.11 | 0.29 | 0.43 | 0.52 | 0.60 | 0.70 |
|---|---|---|---|---|---|---|
| they went along | 0.19 | 0.42 | 0.47 | 0.55 | 0.61 | 0.66 |

So it knows when they are likely to say no, and is never sure of a yes: at its surest they want something else in one of three. Where an agent stands still and waits for their word (210) its share
tells the two apart worse, at 0.60, than where the agent goes on (382), at 0.69; 0.5 is chance.

### How well their answers were read

A far stronger model read all 630 once more, for this check alone. Of those that had been read as going along it says the same of 89 in 100, of another option 74, of a way of their own 80. Looked at
by hand, 64 of those where the two differ: the first had it right in 15, the stronger one in 19, and 30 can be read either way ("merge it", to a question of merging and releasing). So about 1 in 20
was read plainly wrong. Where both read the same the own model has 299 of 415 right, 72 in 100, and what the agent proposes 272, 66. Which option the agent itself proposes it names the same in 89 of
100; asked with these in their place the own model has the same 340 right, and taught with them too 335.

Chief's own model asked once more with the options the other way round says the same of 277 in 318. Of these the stronger one agrees with 87 in 100, of all with 84: too little for a second thought on each.

### The sentence before the letter

The letter alone is learned by heart: taught more calls, or each more often, the 9B gets surer and has no more right. So each call is learned twice, once as it is asked, and once with one sentence of what
they settled in front of the letter, as reading has it. The same 271 calls taught both ways, asked for these 138 and for 80 that an agent's own forms had asked (October and November):

| | right of 218 | log-loss |
|---|---|---|
| The letter | 104 | 1.30 |
| The letter, twice as often: as many steps as with the sentence | 96 | 2.02 |
| **The letter and the sentence** | **118** (29 to 15) | **1.17** (0.06 to 0.19 less than the letter) |

That is how it was chosen. On the 230 above it had two more right, and was far less off. It is asked for the letter alone: made to say the sentence first, the one that had learned from 152 calls had 64 of the
138 right in place of 70. With the sentence it makes no difference how often each call is shown: of the 186 with an option that of 271 calls shown once had 130, twice 125, and three times 126; the letter alone had
125 shown once, and 114 shown three times.

### What Auto takes

Small things that an agent waits for, where the pick is what it proposes itself (`decide/auto.ts`). Of the 592 calls that had a proposal 58 were small and waited for, and they had gone along with 31.
By its pick alone Auto would have taken 43 of these, 25 rightly. But it also leaves them ten minutes with an agent that they are talking with themselves, and that is what counts: 29 of the 43 they had
answered in such a talk, half of them within 79 seconds, and there they went along 14 times. Who talks with an agent about its design wants to talk. Of the other 14, 13 of them of sessions whose times
are not known any more, it has 11 right.

Nothing else found those that were wrong: not its share for what the agent proposes (0.51 on the small ones, where 0.5 is chance), nor how often they had gone along with that kind so far (0.47).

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
