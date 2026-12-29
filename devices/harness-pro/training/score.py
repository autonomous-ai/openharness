"""How often a pick is the person's call, on decisions it has never seen, beside what needs no model at all.

    score.py decisions.jsonl                                                    Chief's own pick
    score.py decisions.jsonl --zone Asia/Ho_Chi_Minh --adapter adapter          and an adapter's
"""

import argparse
import json
from collections import Counter
from math import sqrt
from pathlib import Path

from dataset import moment, read, split

# Below this a share says nothing: 14 right of 20 may be anything from 48% to 85%.
ENOUGH = 20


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


def without_a_model(train, held):
    """The baselines: a model that does not beat each of them has learned nothing worth using."""
    calls = Counter(question.call for question in train)

    def commonest(question):
        return max(range(len(question.asked["options"])), key=lambda option: (calls[option], -option))

    return {
        "Chief's pick": [question.pick for question in held],
        "always the first": [0 for _ in held],
        "the most common": [commonest(question) for question in held],
    }


def right(held, answers):
    return sum(answer == question.call for question, answer in zip(held, answers, strict=True))


def table(held, picks):
    """All of them, then by kind."""
    # An adapter goes by the last part of its path.
    picks = {Path(name).name: answers for name, answers in picks.items()}
    lines, wide = [], max(map(len, picks))
    for name, answers in picks.items():
        lines.append(f"{name:<{wide}} {said(right(held, answers), len(held))}")
    for kind, asked in Counter(question.asked["kind"] for question in held).most_common():
        lines.append(f"{kind}:")
        for name, answers in picks.items():
            of_kind = [(question, answer) for question, answer in zip(held, answers) if question.asked["kind"] == kind]
            lines.append(f"  {name:<{wide}} {said(right(*zip(*of_kind)), asked)}")
    return "\n".join(lines)


def seen(adapter):
    """What an adapter was trained on, as train.py wrote it beside it."""
    return json.loads(Path(adapter, "trained.json").read_text())


def unseen(held, trained):
    """The held-out calls that none of these adapters learned from: one in use may have been trained on a newer log."""
    return [question for question in held if all(question.at > moment(one["to"]) for one in trained)]


def main():
    parser = argparse.ArgumentParser(description="How often a pick is the person's call.")
    parser.add_argument("decisions")
    parser.add_argument("--zone", help="where the person lives, such as Asia/Ho_Chi_Minh")
    parser.add_argument("--adapter", action="append", default=[], help="an adapter to score, or several")
    parser.add_argument("--before", action="store_true", help="and its model without it, as it was before it learned")
    parser.add_argument("--json", action="store_true", help="how many each had right, for nightly.py and sweep.py")
    given = parser.parse_args()
    train, held = split(read(given.decisions)[0])
    trained = [seen(adapter) for adapter in given.adapter]
    held = unseen(held, trained)
    picks = without_a_model(train, held)
    if given.adapter:
        import model  # PyTorch: seconds to load, and Chief's own share needs none of it

        for adapter, one in zip(given.adapter, trained):
            learned, tokenizer = model.load(one["base"], adapter)
            picks[adapter] = model.answers(learned, tokenizer, held, given.zone)
            if given.before:
                with learned.disable_adapter():
                    picks[f"{adapter} before"] = model.answers(learned, tokenizer, held, given.zone)
    if given.json:
        print(json.dumps({"held": len(held), "right": {name: right(held, answers) for name, answers in picks.items()}}))
    else:
        print(table(held, picks))


if __name__ == "__main__":
    main()
