"""How often a pick is the person's call, on decisions it has never seen, beside what needs no model at all.

    score.py decisions.jsonl                                                    Chief's own pick
    score.py decisions.jsonl --zone Asia/Tokyo --adapter adapter          and an adapter's
"""

import argparse
import json
from collections import Counter
from itertools import compress
from math import comb, sqrt
from pathlib import Path

from dataset import beside as decided_before
from dataset import is_option, is_own_way, messages, moment, read, split

# Below this a share says nothing: 14 right of 20 may be anything from 48% to 85%.
ENOUGH = 20


def interval(right, asked):
    """Where the true share lies, 19 times in 20 (Wilson's: it holds for few decisions and near 0 and 1)."""
    z = 1.96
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


def numbers(held, picks):
    """The same for another script: how many each had right, and which."""
    each = {name: marks(held, answers) for name, answers in picks.items()}
    return json.dumps({"held": len(held), "marks": each, "right": {name: mark.count("1") for name, mark in each.items()}})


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
    questions = read(given.decisions)[0]
    train, held = split(questions, given.newest)
    trained = [seen(adapter) for adapter in given.adapter]
    held = unseen(held, trained)
    picks = without_a_model(train, held)
    if given.adapter:
        import model  # PyTorch: seconds to load, and Chief's own share needs none of it

        for adapter, one in zip(given.adapter, trained):
            learned, tokenizer = model.load(one["base"], adapter)
            # As Chief asks it: with what they had decided before that question, held-out calls too.
            picks[adapter] = [option for option, _ in model.answers(learned, tokenizer, held, given.zone, questions)]
            with learned.disable_adapter():
                if given.before:
                    picks[f"{adapter} before"] = [option for option, _ in model.answers(learned, tokenizer, held, given.zone, questions)]
                if given.recalled and RECALLED not in picks:
                    asked = [(messages(one.asked, given.zone, before=decided_before(one, questions, given.zone)), len(one.asked["options"])) for one in held if one.recalled is None]
                    here = iter(model.likeliest(learned, tokenizer, asked))
                    picks[RECALLED] = [next(here) if one.recalled is None else one.recalled for one in held]
    print(numbers(held, picks) if given.json else table(held, picks))


if __name__ == "__main__":
    main()
