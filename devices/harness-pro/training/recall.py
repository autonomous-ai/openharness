"""The pick with the person's own past calls beside the question, by a model that learned from none of them: asked without
them, with the 16 most like the question, and with all of them, for the calls that sweep.py holds out.

    recall.py --zone Asia/Ho_Chi_Minh < decisions.jsonl           Chief's own model, by ~/.config/harness/pro-relay.key
    recall.py --zone Asia/Ho_Chi_Minh --here < decisions.jsonl    this computer's, on its card (model.py)
    ... --newest                                                  by the newest fifth: once, when the way is chosen

It keeps nothing, and what it prints has none of their words. Chief's own model needs no more than Python 3.12.
"""

import argparse
import sys

from ask import Here, Relay
from dataset import known, messages, moments, nearest, split, understood
from score import numbers, table, without_a_model


def beside(way, question, older, zone):
    """The past calls shown with a question: of what it could have known, only what the older part holds, as an adapter would
    have learned from that."""
    past = known(question, older)
    return {"alone": lambda: (), "nearest": lambda: nearest(question, past, zone), "all": lambda: past}[way]()


WAYS = {"alone": "asked alone", "nearest": "with the 16 nearest", "all": "with all of them"}


def recall(parts, zone, model, ways=WAYS):
    """What it picks each way, over all that was held out."""
    held, picks = [], {}
    for older, newest in parts:
        held += newest
        chosen = without_a_model(older, newest)
        for way in ways:
            asked = [messages(question.asked, zone, past=beside(way, question, older, zone)) for question in newest]
            chosen[WAYS[way]] = model.choose([(said, len(question.asked["options"])) for said, question in zip(asked, newest)])
        for way, answers in chosen.items():
            picks.setdefault(way, []).extend(answers)
        print(f"{len(held)} asked", file=sys.stderr, flush=True)
    return held, picks


def main():
    parser = argparse.ArgumentParser(description="The pick with the person's own past calls beside the question.")
    parser.add_argument("--zone", required=True, help="where the person lives, such as Asia/Ho_Chi_Minh")
    parser.add_argument("--here", action="store_true", help="this computer's own model, on its card")
    parser.add_argument("--base", help="another model than this computer's own")
    parser.add_argument("--newest", type=int, nargs="?", const=0, help="by the newest fifth, once the way is chosen; or by so many, of made-up people")
    parser.add_argument("--way", choices=WAYS, action="append", help="one way alone")
    parser.add_argument("--json", action="store_true", help="how many each had right, for sweep.py")
    given = parser.parse_args()
    questions, _ = understood(sys.stdin.buffer.read().decode("utf-8"))
    parts = moments(questions) if given.newest is None else [split(questions, given.newest)]
    held, picks = recall(parts, given.zone, Here(given.base) if given.here else Relay(), given.way or WAYS)
    print(numbers(held, picks) if given.json else table(held, picks))


if __name__ == "__main__":
    main()
