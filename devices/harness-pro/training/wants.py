"""What a person asks for with what they take: "yes, but run the tests first". Learned from what they said before, as a
sentence Chief can say when it brings the next one, and held against what they then said.

    wants.py --zone Asia/Ho_Chi_Minh < decisions.jsonl           Chief's own model, by ~/.config/harness/pro-relay.key
    wants.py --zone Asia/Ho_Chi_Minh --here < decisions.jsonl    this computer's, on its card (model.py)
    ... --newest                                                 by the newest fifth: once

The model is asked two plain things: what an answer asked for on top of its option, in a few words, and whether another
answer asked for the same. No habit is named by it: what Chief says is one of those few words, as near to theirs as it gets.
Code does the rest. It leaves out what only repeats an option, tries the ones most like the others, and counts: something is
"usual" only where they asked for it in at least half of the past answers of its kind. What is judged was not seen by what
chose the sentence.

It keeps nothing. It prints sentences about the person: they are for the person, and for no log, commit or message.
"""

import argparse
import re
import sys

from ask import Here, Relay
from dataset import clip, moments, split, understood
from score import said

# Asked for at least so often, and in this share of the past answers of its kind; and how many things are tried for a kind.
TIMES, USUALLY, TRIED = 4, 0.5, 3

EXTRA = """One person was asked something by an agent and took one of its options. Say what they asked for on top of taking it, as a thing an agent can do, in at most six words. For example: get a second opinion first.

If they asked for nothing on top, answer with the one word: nothing."""

# With no examples a small model says yes to nearly all.
DID = """One person took an option and said something with it. Say whether they asked for this one thing with it, in whatever words. Answer with its letter and nothing else.

For example, "yes, but not before Ann has seen it" asks for this: have Ann look at it first. "Yes, go" does not, and neither does "yes, and keep it short"."""


def stems(text):
    return {word.removesuffix("s") for word in re.findall(r"\w+", text.lower()) if len(word) > 2}


def repeats(thing, options):
    """It says no more than one of the options does: that is the choice, and not what they ask for with it."""
    mine = stems(thing)
    return not mine or any(len(mine & stems(option)) >= 2 / 3 * len(mine) for option in options)


def on_top(model, calls):
    """For each of the calls what it asked for beyond its option, in a few words, or None."""
    asked = [
        [{"role": "system", "content": EXTRA}, {"role": "user", "content": f"They were asked: {clip(one.asked['question'], 300)}\nThey took: {clip(one.asked['options'][one.call], 120)}\nThey said: \"{one.words}\""}]
        for one in calls
    ]
    things = []
    for one, thing in zip(calls, model.write_each(asked), strict=True):
        thing = clip(thing.strip().partition("\n")[0].strip(' ."*'), 80)
        is_one = thing and not re.match(r"(nothing|none)\b", thing, re.I) and not repeats(thing, [f"{one.asked['question']} {option}" for option in one.asked["options"]])
        things.append(thing if is_one else None)
    return things


def likeliest(things):
    """The few of them that are most like the others, and not like each other."""
    held = [(thing, stems(thing)) for thing in things if thing]
    ranked = sorted(dict.fromkeys(thing for thing, _ in held), key=lambda thing: -sum(len(stems(thing) & other) / len(stems(thing) | other) for _, other in held))
    tried = []
    for thing in ranked:
        if len(tried) < TRIED and not any(stems(thing) & stems(other) for other in tried):
            tried.append(thing)
    return tried


def did(model, calls, thing):
    """Whether each of the calls asked for this one thing. Asked both ways round, and yes only when it says so twice: a small
    model leans to the letter A."""
    asked = [
        ([{"role": "system", "content": DID}, {"role": "user", "content": f"They took: {clip(one.asked['options'][one.call], 120)}\nThey said: \"{one.words}\"\n\nDid they ask for this: {thing}?\n\nA. {first}\nB. {second}"}], 2)
        for first, second in (("Yes", "No"), ("No", "Yes"))
        for one in calls
    ]
    chosen = model.choose(asked, thoughts=1)
    return [(first, turned) == (0, 1) for first, turned in zip(chosen, chosen[len(calls) :])]


def usual(model, calls):
    """For each kind of question the thing they usually ask for with it, how often they did, and of how many."""
    found = {}
    for kind in dict.fromkeys(one.asked["kind"] for one in calls):
        of_kind = [one for one in calls if one.asked["kind"] == kind]
        if len(of_kind) < TIMES:
            continue
        times = {thing: sum(did(model, of_kind, thing)) for thing in likeliest(on_top(model, of_kind))}
        best = max(times, key=times.get, default=None)
        if best and times[best] >= max(TIMES, USUALLY * len(of_kind)):
            found[kind] = (best, times[best], len(of_kind))
    return found


def learn(model, older, newest):
    """What is usual by the older calls, and of the newer: for each kind whether they asked for its usual thing, each time;
    whether they asked for the most usual of all, whatever the kind; and with how many they asked for anything."""
    older, newest = ([one for one in part if one.words] for part in (older, newest))
    found = usual(model, older)
    later = {kind: did(model, of_kind, found[kind][0]) for kind in found if (of_kind := [one for one in newest if one.asked["kind"] == kind])}
    most = max(found.values(), key=lambda one: one[1], default=None)
    return found, later, did(model, newest, most[0]) if most else [], sum(thing is not None for thing in on_top(model, newest))


def main():
    parser = argparse.ArgumentParser(description="What a person asks for with what they take, and how well it is known before they say it.")
    parser.add_argument("--zone", help="as the others take it; nothing here hangs on it")
    parser.add_argument("--here", action="store_true", help="this computer's own model, on its card")
    parser.add_argument("--base", help="another model than this computer's own")
    parser.add_argument("--newest", action="store_true", help="by the newest fifth, once")
    given = parser.parse_args()
    questions, _ = understood(sys.stdin.buffer.read().decode("utf-8"))
    parts = [split(questions)] if given.newest else moments(questions)
    model = Here(given.base) if given.here else Relay()

    times, any_kind, asked, lines = [], [], 0, []
    for older, newest in parts:
        found, later, anywhere, something = learn(model, older, newest)
        times += [one for kind in later.values() for one in kind]
        any_kind += anywhere
        asked += something
        # What it would say now is by the longest log.
        lines = lines or [f'  {kind}: "You usually ask for this with it: {thing}."  before {before} of {of}, then {sum(later.get(kind, []))} of {len(later.get(kind, []))}' for kind, (thing, before, of) in found.items()]
        print(f"{sum(len(part) for _, part in parts[: parts.index((older, newest)) + 1])} held out", file=sys.stderr, flush=True)

    print(f"with {asked} of {sum(len(newest) for _, newest in parts)} held-out calls they asked for something on top")
    if not lines:
        raise SystemExit("and nothing so often that it is usual")
    print(f"Chief would have said what is usual {len(times)} times: right {said(sum(times), len(times))}")
    print(f"the most usual of all, said each time:           right {said(sum(any_kind), len(any_kind))}\n")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
