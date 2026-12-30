"""How often a pick is the person's call, on decisions it has never seen, beside what needs no model at all.

    score.py decisions.jsonl                                                    Chief's own pick
    score.py decisions.jsonl --zone Asia/Tokyo --adapter adapter          and an adapter's
"""

import argparse
import json
from collections import Counter
from itertools import compress, groupby
from math import comb, floor, sqrt
from pathlib import Path

from dataset import is_option, is_own_way, known, messages, moment, nearest, read, split

# Below this a share says nothing: 14 right of 20 may be anything from 48% to 85%.
ENOUGH = 20
# What Chief decides alone has to be their own call so often, and this sure of it: nine times in ten the true share is no less. Where nine in ten of 50 or more
# were right was once enough, and it did not hold for calls it had not judged: on random halves of 1,446 of one person's, 0.88 were right where 480 had judged,
# 0.83 with 240 and 0.78 with 120. So it is 0.93, 0.91 and 0.87, and where few judge there is mostly no bar yet (2026-12-31).
ALONE = 0.9
SURELY = 1.28
# How sure the reading of an old session has to be, to judge by it. Of one person's calls that were read less surely, the model
# had 77 of 136 right below 0.8 and 137 of 174 up to here, against 558 of 653 above: many a miss there is the reading's own.
# With all of them the share that one night found did not hold for the calls after it (82% in place of 90%), with these it
# did: 114 of 128, and the other way round 144 of 158 (2026-12-30).
READ = 0.95


def interval(right, asked, z=1.96):
    """Where the true share lies, 19 times in 20 (Wilson's: it holds for few decisions and near 0 and 1)."""
    share, room = right / asked, z * z / asked
    middle, half = share + room / 2, z * sqrt(share * (1 - share) / asked + room / (4 * asked))
    return (middle - half) / (1 + room), (middle + half) / (1 + room)


def said(right, asked):
    if asked < ENOUGH:
        return f"not enough yet, {asked} of {ENOUGH}"
    low, high = interval(right, asked)
    return f"{right} of {asked}, {right / asked:.0%} ({low:.0%} to {high:.0%})"


def luck(only_one, only_other):
    """How often luck alone sets two equal ways this far apart, by the calls that only one of them had right: the exact sign
    test. The calls both had right, or neither, say nothing of which is better."""
    asked, fewer = only_one + only_other, min(only_one, only_other)
    return min(1.0, 2 * sum(comb(asked, right) for right in range(fewer + 1)) / 2**asked)


def marks(held, answers):
    """Which calls it had right, in their order: 1 or 0 for each, and 0 where they went a way of their own, as no pick is that. Two ways can be compared by it, and it holds no words."""
    return "".join(str(int(answer == question.call)) for question, answer in zip(held, answers, strict=True))


def beside(ours, theirs):
    """Two ways on the same calls."""
    only_ours = sum(mark == ("1", "0") for mark in zip(ours, theirs))
    only_theirs = sum(mark == ("0", "1") for mark in zip(ours, theirs))
    return f"{only_ours} to {only_theirs}, p {luck(only_ours, only_theirs):.2f}"


CHIEF, PROPOSED, RECALLED = "Chief's pick", "what the agent proposes", "recalled"


def without_a_model(train, held):
    """The baselines: a model that does not beat each of them has learned nothing worth using."""
    calls = Counter(question.call for question in train if not is_own_way(question))

    def commonest(question):
        return max(range(len(question.asked["options"])), key=lambda option: (calls[option], -option))

    return {
        CHIEF: [question.pick for question in held],
        PROPOSED: [question.asked["proposed"] if is_option(question.asked["proposed"], question.asked["options"]) else 0 for question in held],
        "always the first": [0 for _ in held],
        "the most common": [commonest(question) for question in held],
    }


def right(held, answers):
    return sum(answer == question.call for question, answer in zip(held, answers, strict=True))


def table(held, picks):
    """All of them, each beside Chief's pick, then by kind, then which calls each had right: of the calls with an option, as no
    pick can be right about the others."""
    theirs = [not is_own_way(question) for question in held]
    # An adapter goes by the last part of its path.
    picks = {Path(name).name: list(compress(answers, theirs)) for name, answers in picks.items()}
    held = list(compress(held, theirs))
    each = {name: marks(held, answers) for name, answers in picks.items()}
    wide = max(map(len, picks))
    lines = [f"{'':<{wide}} {'right':<28} only it right, to only Chief's pick"]
    for name, answers in picks.items():
        lines.append(f"{name:<{wide}} {said(right(held, answers), len(held)):<28} {'' if name == CHIEF else beside(each[name], each[CHIEF])}".rstrip())
    for kind, asked in Counter(question.asked["kind"] for question in held).most_common():
        lines.append(f"{kind}:")
        for name, answers in picks.items():
            of_kind = [(question, answer) for question, answer in zip(held, answers) if question.asked["kind"] == kind]
            lines.append(f"  {name:<{wide}} {said(right(*zip(*of_kind)), asked)}")
    return "\n".join([*lines, "which calls each had right, oldest first:", *(f"  {name:<{wide}} {each[name]}" for name in picks)])


def judges_the_bar(question):
    """Its reading is sure, and they had not heard Chief's pick."""
    return question.read >= READ and not question.seen


def alone(held, said):
    """How sure a model has to be for Chief to decide alone: of what it then takes, nine in ten are their call, by the lower end of where the true
    share lies: 15 of 15 are the least that say so. The deepest bar that holds is taken. `said`: its
    option for each, and how sure it was. Taken is only what the agent itself proposes, and nothing that cannot be undone.
    Where they went a way of their own each pick is a wrong one: that is what the bar is for.
    Those that they made after they had heard Chief's pick say nothing of it. With `share`, how many of all others that is, and `right`, how many of those were theirs. None where nothing reaches it."""
    surely = [(question, option, sure) for question, (option, sure) in zip(held, said, strict=True) if judges_the_bar(question)]
    free = [(sure, option == question.call) for question, option, sure in surely if option == question.asked["proposed"] and not question.final]
    found, taken, right = None, 0, 0
    # Those that are as sure as each other are all taken, or none.
    for sure, same in groupby(sorted(free, reverse=True), key=lambda one: one[0]):
        same = [is_theirs for _, is_theirs in same]
        taken, right = taken + len(same), right + sum(same)
        if interval(right, taken, SURELY)[0] >= ALONE:
            found = {"sure": floor(sure * 1000) / 1000, "share": round(taken / len(surely), 2), "right": round(right / taken, 2)}
    return found


def numbers(held, picks, may=None):
    """The same for another script: how many each had right, and which. `may`: from where on Chief may decide by an adapter."""
    each = {name: marks(held, answers) for name, answers in picks.items()}
    return json.dumps({"held": len(held), "marks": each, "right": {name: mark.count("1") for name, mark in each.items()}, "alone": may or {}})


def seen(adapter):
    """What an adapter was trained on, as train.py wrote it beside it."""
    return json.loads(Path(adapter, "trained.json").read_text())


def unseen(held, trained):
    """The held-out calls that none of these adapters learned from: one in use may have been trained on a newer log."""
    return [question for question in held if all(question.at > moment(one["to"]) for one in trained)]


def main():
    parser = argparse.ArgumentParser(description="How often a pick is the person's call.")
    parser.add_argument("decisions")
    parser.add_argument("--zone", help="where the person lives, such as Asia/Tokyo")
    parser.add_argument("--adapter", action="append", default=[], help="an adapter to score, or several")
    parser.add_argument("--before", action="store_true", help="and its model without it, as it was before it learned")
    parser.add_argument("--recalled", action="store_true", help="and the pick with their past calls beside the question: Chief's, where it made one so, else this model's before it learned")
    parser.add_argument("--newest", type=int, help="how many are held out, in place of a fifth: of made-up people")
    parser.add_argument("--json", action="store_true", help="how many each had right, for nightly.py and sweep.py")
    given = parser.parse_args()
    train, held = split(read(given.decisions)[0], given.newest)
    trained = [seen(adapter) for adapter in given.adapter]
    held = unseen(held, trained)
    picks, may = without_a_model(train, held), {}
    if given.adapter:
        import model  # PyTorch: seconds to load, and Chief's own share needs none of it

        for adapter, one in zip(given.adapter, trained):
            learned, tokenizer = model.load(one["base"], adapter)
            said = model.answers(learned, tokenizer, held, given.zone)
            picks[adapter], may[adapter] = [option for option, _ in said], alone(held, said)
            with learned.disable_adapter():
                if given.before:
                    picks[f"{adapter} before"] = [option for option, _ in model.answers(learned, tokenizer, held, given.zone)]
                if given.recalled and RECALLED not in picks:
                    asked = [(messages(one.asked, given.zone, past=nearest(one, known(one, train), given.zone)), len(one.asked["options"])) for one in held if one.recalled is None]
                    here = iter(model.likeliest(learned, tokenizer, asked))
                    picks[RECALLED] = [next(here) if one.recalled is None else one.recalled for one in held]
    print(numbers(held, picks, may) if given.json else table(held, picks))
    if not given.json:
        for adapter, one in may.items():
            print(f"{Path(adapter).name} may decide alone: " + (f"{one['share']:.0%} of them, {one['right']:.0%} right, from {one['sure']} sure on" if one else "nothing yet"))


if __name__ == "__main__":
    main()
