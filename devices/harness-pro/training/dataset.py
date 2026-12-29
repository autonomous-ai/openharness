"""A person's decisions.jsonl as questions with a known answer, and the words a model is asked with.

A model sees what was known when the decision opened and nothing else. ASKED names what goes in, so a field added to a
Decision later stays out until someone puts it here. Nothing in this folder prints, logs or keeps a person's words.

    dataset.py decisions.jsonl      how many there are, and how they divide
"""

import argparse
import json
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from string import ascii_uppercase
from zoneinfo import ZoneInfo

ASKED = ("t", "kind", "question", "options", "facts", "spoken")
# Written once the person has said something to it.
ANSWERED = ("call", "words", "reason", "how", "until", "called", "sent", "outcome")
# Names and numbers of the record, which say nothing of the decision, and Chief's own pick: a model shown the pick can
# copy it, and once this model makes the pick it would be reading its own answers.
LEFT_OUT = ("id", "on", "n", "w", "agent", "machine", "message", "saw", "also", "screen", "pick", "why", "by", "imported")

SYSTEM = (
    "You know one person well: how they decide, and what they always or never do. An agent that works for them needs a "
    "decision. Say which option they choose. Answer with its letter and nothing else."
)


@dataclass(frozen=True)
class Question:
    id: str
    """Only the fields of ASKED."""
    asked: dict
    """The option the person chose."""
    call: int
    """The option Chief chose before they answered; None where it chose none that is there."""
    pick: int | None
    """When they answered."""
    at: datetime
    """A call from before Chief, brought in: it trains, and is never held out."""
    imported: bool


def moment(text):
    at = datetime.fromisoformat(text)
    return at if at.tzinfo else at.replace(tzinfo=timezone.utc)


def is_option(value, options):
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value < len(options)


def written(record):
    """When a line was written. Each of a person's computers adds its lines to those of the others: their order in the file
    says nothing."""
    return moment(record.get("w") or record.get("called") or record["t"])


def as_it_stands(history):
    """What the person said to Chief stands; with none, the newest line."""
    said = [record for record in history if record.get("how") == "said"]
    return (said or history)[-1]


def as_asked(history):
    """The record as it stood while the person had not answered: a later line may be reworded with the answer known."""
    waiting = []
    for record in history:
        if record.get("call") is not None or record.get("how") in ("said", "typed", "moved_on"):
            break
        waiting.append(record)
    return waiting[-1] if waiting else history[0]


def read(path):
    """The questions the person answered with one of the options, oldest answer first, and what was left aside and why."""
    histories, aside = {}, Counter()
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            record = json.loads(line)
            for time in ("t", "called", "w"):
                moment(record.get(time) or record["t"])
            histories.setdefault(record["id"], []).append(record)
        except (ValueError, KeyError, TypeError):
            aside["not a decision"] += 1

    questions = []
    for id, history in histories.items():
        history.sort(key=written)
        last, first = as_it_stands(history), as_asked(history)
        options, how, call = first.get("options") or [], last.get("how"), last.get("call")
        if how in ("later", "moved_on"):
            aside[how.replace("_", " ")] += 1
        elif how is None and call is None:
            aside["waiting"] += 1
        elif call is None:
            aside["none of the options"] += 1
        elif not is_option(call, options) or not 2 <= len(options) <= len(ascii_uppercase):
            aside["not a decision"] += 1
        else:
            questions.append(Question(
                id=id,
                asked={field: first.get(field) for field in ASKED},
                call=call,
                pick=first.get("pick") if is_option(first.get("pick"), options) else None,
                at=moment(last.get("called") or last["t"]),
                imported=bool(last.get("imported")),
            ))
    return sorted(questions, key=lambda question: (question.at, question.id)), aside


def split(questions):
    """The older part to train on and the newest fifth of the person's own calls, never trained on.

    A call brought in from before is dropped where it is not older than all that is held out: it may be one the log holds
    too, and would show its answer.
    """
    own = [question for question in questions if not question.imported]
    if len(own) < 5:
        return questions, []
    since = own[-(len(own) // 5)].at
    return [question for question in questions if question.at < since], [question for question in own if question.at >= since]


def clip(text, length):
    text = " ".join(str(text or "").split())
    return text if len(text) <= length else text[: length - 1] + "…"


def orders(question):
    """The ways its options are laid out to train on: as asked, then turned until each has stood in each place once, so
    that the model learns what the person chooses and not where it stood."""
    count = len(question.asked["options"])
    return [tuple((place + turn) % count for place in range(count)) for turn in range(count)]


def messages(asked, zone, order=None):
    """What the model is asked. `zone` is where the person lives: a habit of a Friday is one of their Fridays."""
    options = asked["options"]
    lines = [
        f"Kind: {clip(asked['kind'], 40)}",
        f"When: {moment(asked['t']).astimezone(ZoneInfo(zone)):%A %H:%M}",
        f"Question: {clip(asked['question'], 600)}",
    ]
    facts = [clip(fact, 300) for fact in (asked["facts"] or [])[:12]]
    if facts:
        lines += ["Facts:", *(f"- {fact}" for fact in facts)]
    if asked["spoken"]:
        lines.append(f"Chief says: {clip(asked['spoken'], 600)}")
    lines.append("Options:")
    lines += [f"{ascii_uppercase[place]}. {clip(options[option], 200)}" for place, option in enumerate(order or range(len(options)))]
    return [{"role": "system", "content": SYSTEM}, {"role": "user", "content": "\n".join(lines)}]


def main():
    parser = argparse.ArgumentParser(description="How many decisions there are, and how they divide.")
    parser.add_argument("decisions")
    questions, aside = read(parser.parse_args().decisions)
    train, held = split(questions)
    print(f"{len(questions)} answered: {len(train)} to train on ({sum(q.imported for q in train)} brought in), {len(held)} held out")
    for name, count in Counter(question.asked["kind"] for question in questions).most_common():
        print(f"  {name}: {count}")
    for name, count in aside.most_common():
        print(f"left aside, {name}: {count}")


if __name__ == "__main__":
    main()
