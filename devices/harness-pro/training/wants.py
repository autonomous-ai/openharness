"""What a person asks for with what they take: "yes, but run the tests first". Learned from what they said before, as a
sentence Chief can say when it brings the next one, and held against what they then said.

    wants.py --zone Asia/Ho_Chi_Minh < decisions.jsonl           Chief's own model, by ~/.config/harness/pro-relay.key
    wants.py --zone Asia/Ho_Chi_Minh --here < decisions.jsonl    this computer's, on its card (model.py)
    ... --newest                                                 by the newest fifth: once

The model says what was asked for on top of each option, names what comes back, and reads each answer for it. Code does the
rest: it leaves out what only repeats an option, and it counts. A sentence with "usually" in it is said only where that is so
of the calls before, and what is judged was not seen by what chose the sentence.

It keeps nothing. It prints sentences about the person: they are for the person, and for no log, commit or message.
"""

import argparse
import re
import sys
from collections import Counter

from ask import Here, Relay
from dataset import BEFORE, NOW, clip, known, messages, moments, nearest, split, told, understood
from score import ENOUGH, said

# Things named at most, and asked for at least so often before one is said, and in this share of the calls it is said for.
NAMED, TIMES, USUALLY = 8, 4, 0.5

EXTRA = """One person was asked something by an agent and took one of its options. Say what they asked for on top of taking it, as a thing an agent can do, in at most six words. For example: get a second opinion first.

If they asked for nothing on top, answer with the one word: nothing."""

NAME = f"""These are things that one person asked for, each on a line. Find those that come back, in whatever words.

Name at most {NAMED}, each asked for three times or more. Two that come to the same are one. Leave out what was asked for once or twice.

Write one line for each and nothing else: the thing in three to eight words, then |, then a sentence to them that begins with "You usually". For example: a second opinion first | You usually want a second opinion first.

Write "none" if nothing comes back."""

# With no examples a small model called 15 of 24 different things the same; with them none.
SAME = """One person asks for things with what they choose. Say whether these two come to the same: whoever does the one has done what the other asks. Answer with its letter and nothing else.

For example, "keep the old one for now" and "do not remove it yet" come to the same. "Keep the old one for now" and "ask the lawyer first" are two different things, and so are most."""

READ = "One person took an option and said something with it. Say which of these things they asked for with it, in whatever words. Answer with its letter and nothing else."

EXPECT = "You know one person well. An agent that works for them asks for a decision, and they will take one of its options. Say what they will ask for with it, by what they asked for before when it was much the same. Answer with its letter and nothing else."

NOTHING = "none of these"


def lettered(wants):
    """The things to choose from, with "none of these" first."""
    return "\n".join(f"{chr(ord('A') + place)}. {want}" for place, want in enumerate([NOTHING, *(want for want, _ in wants)]))


def words(text):
    return {word for word in re.findall(r"\w+", text.lower()) if len(word) > 2}


def repeats(thing, options):
    """It says no more than one of the options does: that is the choice, and not what they ask for with it."""
    mine = words(thing)
    return not mine or any(len(mine & words(option)) >= 2 / 3 * len(mine) for option in options)


def on_top(model, calls):
    """What each of the calls asked for beyond its option, in a few words, where it did."""
    asked = [
        [{"role": "system", "content": EXTRA}, {"role": "user", "content": f"They were asked: {clip(one.asked['question'], 300)}\nThey took: {clip(one.asked['options'][one.call], 120)}\nThey said: \"{one.words}\""}]
        for one in calls
    ]
    things = []
    for one, thing in zip(calls, model.write_each(asked), strict=True):
        thing = clip(thing.strip().partition("\n")[0].strip(' ."*'), 80)
        if thing and not re.match(r"(nothing|none)\b", thing, re.I) and not repeats(thing, [f"{one.asked['question']} {option}" for option in one.asked["options"]]):
            things.append(thing)
    return things


def name(model, calls):
    """What they ask for again and again: (the thing, the sentence) for each."""
    things, options = on_top(model, calls), {option for one in calls for option in one.asked["options"]}
    if len(things) < TIMES:
        return []
    wants = []
    for line in model.write([{"role": "system", "content": NAME}, {"role": "user", "content": "\n".join(things)}]).splitlines():
        want, bar, sentence = line.partition("|")
        want, sentence = re.sub(r"^[\s\d.)*-]+", "", want).strip(" .*"), sentence.strip(" *")
        if bar and re.match(r"You usually\b", sentence) and not repeats(want, options):
            wants.append((clip(want, 80), clip(sentence, 140)))
    return merged(model, wants[:NAMED])


def merged(model, wants):
    """Without those that come to the same as one before: three names for one habit would each be too rare to be usual."""
    pairs = [(first, second) for second in range(len(wants)) for first in range(second)]
    # Asked both ways round, and the same only when it says so twice: a small model leans to the letter A.
    asked = [
        ([{"role": "system", "content": SAME}, {"role": "user", "content": f"1. {wants[first][0]}\n2. {wants[second][0]}\n\nA. {one}\nB. {other}"}], 2)
        for one, other in (("The same", "Two different things"), ("Two different things", "The same"))
        for first, second in pairs
    ]
    said = model.choose(asked, thoughts=1)
    same = {pair for pair, first, turned in zip(pairs, said, said[len(pairs) :]) if (first, turned) == (0, 1)}
    return [want for second, want in enumerate(wants) if not any((first, second) in same for first in range(second))]


def read(model, calls, wants):
    """Which of these each of the calls asked for, by what they said: its place in `wants`, or None."""
    asked = [
        [{"role": "system", "content": READ}, {"role": "user", "content": f"They were asked: {clip(one.asked['question'], 300)}\nThey took: {clip(one.asked['options'][one.call], 120)}\nThey said: \"{one.words}\"\n\n{lettered(wants)}"}]
        for one in calls
    ]
    return [place - 1 if place else None for place in model.choose([(one, len(wants) + 1) for one in asked], thoughts=1)]


def by_kind(calls, asked_for, questions):
    """The thing they asked for in most of the past calls of a question's kind, where there is one."""
    of_kind, times = Counter(one.asked["kind"] for one in calls), Counter((one.asked["kind"], want) for one, want in zip(calls, asked_for) if want is not None)
    expected = []
    for question in questions:
        kind = question.asked["kind"]
        found = max((want for of, want in times if of == kind), key=lambda want: times[kind, want], default=None)
        expected.append(found if found is not None and times[kind, found] >= max(TIMES, USUALLY * of_kind[kind]) else None)
    return expected


def by_nearest(model, calls, questions, wants, zone):
    """What the model expects, with the 16 past calls most like the question beside it."""
    asked = []
    for question in questions:
        past = nearest(question, known(question, calls), zone)
        beside = BEFORE + "\n".join(told(one, zone) for one in past) + NOW if past else ""
        now = messages(question.asked, zone)[1]["content"]
        asked.append(([{"role": "system", "content": EXPECT}, {"role": "user", "content": f"{beside}{now}\n\nWhat they ask for with it:\n{lettered(wants)}"}], len(wants) + 1))
    return [place - 1 if place else None for place in model.choose(asked)]


def learn(model, older, newest, zone):
    """For the calls held out: what each way expected them to ask for, and what they did."""
    spoken = [one for one in older if one.words]
    judged = [one for one in newest if one.words]
    wants = name(model, spoken)
    if not wants:
        return [], [], {}
    before, after = read(model, spoken, wants), read(model, judged, wants)
    most = Counter(want for want in before if want is not None).most_common(1)
    expected = {
        "where it was so of its kind": by_kind(spoken, before, judged),
        "by the 16 nearest": by_nearest(model, spoken, judged, wants, zone),
        "the most asked, each time": [most[0][0] if most else None for _ in judged],
    }
    return wants, after, expected


def share(expected, asked_for):
    """How often it would be said, how often that was right, and how much of what they asked for it knew before."""
    told_them = [(want, did) for want, did in zip(expected, asked_for) if want is not None]
    right = sum(want == did for want, did in told_them)
    return len(told_them), right, sum(did is not None for did in asked_for)


def main():
    parser = argparse.ArgumentParser(description="What a person asks for with what they take, and how well it is known before they say it.")
    parser.add_argument("--zone", required=True, help="where the person lives, such as Asia/Ho_Chi_Minh")
    parser.add_argument("--here", action="store_true", help="this computer's own model, on its card")
    parser.add_argument("--base", help="another model than this computer's own")
    parser.add_argument("--newest", action="store_true", help="by the newest fifth, once")
    given = parser.parse_args()
    questions, _ = understood(sys.stdin.buffer.read().decode("utf-8"))
    parts = [split(questions)] if given.newest else moments(questions)
    model = Here(given.base) if given.here else Relay()

    asked_for, expected, sentences = [], {}, []
    for older, newest in parts:
        wants, after, ways = learn(model, older, newest, given.zone)
        asked_for += after
        for way, chosen in ways.items():
            expected.setdefault(way, []).extend(chosen)
        # What is said now is what the longest log gives.
        sentences = sentences or [(sentence, *share([want if want == place else None for want in ways["where it was so of its kind"]], after)[:2]) for place, (_, sentence) in enumerate(wants)]
        print(f"{len(asked_for)} asked", file=sys.stderr, flush=True)
    if not asked_for:
        raise SystemExit("they ask for nothing again and again in these")

    held, theirs = len(asked_for), sum(want is not None for want in asked_for)
    print(f"{held} calls held out; with {theirs} of them they asked for something they often ask for\n")
    print(f"{'':<28}{'said':<11}{'right when said':<30}known before they asked")
    for way, chosen in expected.items():
        times, right, _ = share(chosen, asked_for)
        print(f"{way:<28}{f'{times} of {held}':<11}{said(right, times) if times else 'never':<30}{right} of {theirs}")
    print("\nwhat Chief could say, at the first of these moments:")
    for sentence, times, right in sentences:
        print(f"  {sentence}  said {times}, right {right}" if times else f"  {sentence}  never: it was not usual of any kind")
    if held < ENOUGH:
        print(f"\nnot enough yet to know how well: {held} of {ENOUGH}")


if __name__ == "__main__":
    main()
