"""A person's decisions.jsonl as questions with a known answer, and the words a model is asked with.

A model sees what was known when the decision opened and nothing else. ASKED names what goes in, so a field added to a
Decision later stays out until someone puts it here. Nothing in this folder prints, logs or keeps a person's words.

    dataset.py decisions.jsonl      how many there are, and how they divide
"""

import argparse
import json
import re
from bisect import bisect_right
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from math import log
from pathlib import Path
from string import ascii_uppercase
from zoneinfo import ZoneInfo

ASKED = ("t", "kind", "question", "options", "facts", "spoken", "proposed")
# Written once the person has said something to it.
ANSWERED = ("call", "words", "settles", "reason", "how", "until", "called", "sent", "outcome")
# Names and numbers of the record, which say nothing of the decision, how Chief says it, and Chief's own pick: a model shown
# the pick can copy it, and once this model makes the pick it would be reading its own answers. That they had heard it is kept
# beside the question (`seen`), for nightly.py to tell.
LEFT_OUT = ("id", "on", "n", "w", "agent", "machine", "message", "saw", "also", "alone", "screen", "shows", "isAtKeyboard", "still", "yes", "no",
            "topic", "tone", "because", "about", "due", "isPlan", "isPrivate", "checkedNames", "warning", "pick", "why", "by", "brought", "beside", "recalled", "sure", "enough", "other", "final", "tried",
            "imported", "read", "order", "afterView", "comes", "isSet")

SYSTEM = (
    "You know one person well: how they decide, and what they always or never do. An agent that works for them needs a "
    "decision. Say which option they choose. Answer with its letter and nothing else."
)

# What a model is told that learns to say what they settled before the letter (train.py). It is taught so, and never asked.
SAYS = (
    "You know one person well: how they decide, and what they always or never do. An agent that works for them needs a "
    "decision. First write in one sentence what they answer. Then write, on a line of its own, the letter of the option that "
    "this comes to, and nothing else."
)

# One option more than were written, always the last, and only in what a model is shown: more than a third of what one person decided took none
# of the options (2026-12-31), and a model that never sees that believes that people always take one. It is in no decision and is never picked.
# The same word for word as in cli/src/chief/decide/recall.ts.
OWN_WAY = "None of these: something of their own"
# Each of the options has a letter, and so has OWN_WAY.
MOST_OPTIONS = len(ascii_uppercase) - 1


@dataclass(frozen=True)
class Question:
    id: str
    """Only the fields of ASKED."""
    asked: dict
    """The option the person chose; how many options there are, where they went a way of their own."""
    call: int
    """The option Chief chose before they answered; None where it chose none that is there."""
    pick: int | None
    """When they answered."""
    at: datetime
    """A call from before Chief, brought in."""
    imported: bool
    """What they said as they chose, and why. Shown of a call that is past, and never of the one that is asked."""
    words: str = ""
    """What they settled, in one sentence, as the model that read it out of their words has it; empty where none did. It is learned from, and shown of no call."""
    settles: str = ""
    """What Chief picked with their past calls beside the question, also where a model of their own picked in the end; None
    where it did not."""
    recalled: int | None = None
    """They had heard Chief's pick when they answered. It counts like any other: in Advice nearly every call is one. Who only read it on
    the Pro's row is not marked."""
    seen: bool = False


def moment(text):
    at = datetime.fromisoformat(text)
    return at if at.tzinfo else at.replace(tzinfo=timezone.utc)


def is_option(value, options):
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value < len(options)


def is_own_way(question):
    """They took none of the options, and said what they want."""
    return question.call == len(question.asked["options"])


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


# Nobody has read a question and answered it within this.
AT_ONCE = timedelta(seconds=1)


def answered(history):
    """The first line with anything of an answer of theirs on it."""
    return next((record for record in history if record.get("how") != "auto" and (record.get("call") is not None or record.get("how") in ("said", "typed"))), None)


def asks(record):
    return record.get("question"), tuple(record.get("options") or ())


def given_again(histories):
    """Those that hold an answer the person gave to another one: sent again after it was lost, or given to one more agent that
    asked the same. Counted twice it weighs twice, and past calls beside the question would show it its own twin
    (cli/src/chief/watch/known.ts has the same rule)."""
    firsts = {id: first for id, history in histories.items() if (first := answered(history)) and not first.get("imported")}
    same = {}
    for first in firsts.values():
        same.setdefault(asks(first), []).append(written(first))
    for times in same.values():
        times.sort()

    def is_near(opened, times):
        """Whether one of these answers was given as that one opened: its own, or another one's."""
        after = bisect_right(times, opened - AT_ONCE)
        return after < len(times) and times[after] < opened + AT_ONCE

    return {id for id, first in firsts.items() if is_near(moment(histories[id][0]["t"]), same[asks(first)])}


def read(path):
    return understood(Path(path).read_text(encoding="utf-8"))


def understood(text):
    """The questions the person answered, with one of the options or in a way of their own, oldest answer first, and what was left aside and why."""
    histories, aside = {}, Counter()
    for line in text.splitlines():
        if not line.strip():
            continue
        try:
            record = json.loads(line)
            for time in ("t", "called", "w"):
                moment(record.get(time) or record["t"])
            histories.setdefault(record["id"], []).append(record)
        except (ValueError, KeyError, TypeError, AttributeError):
            aside["not a decision"] += 1

    questions = []
    for history in histories.values():
        history.sort(key=written)
    again = given_again(histories)
    for id, history in histories.items():
        last, first = as_it_stands(history), as_asked(history)
        recalled = first.get("pick") if first.get("beside") else first.get("recalled")
        options, how, call = first.get("options") or [], last.get("how"), last.get("call")
        if how in ("later", "moved_on"):
            aside[how.replace("_", " ")] += 1
        elif how is None and call is None:
            aside["waiting"] += 1
        elif how == "auto":
            # Learned from, a model would be told that it was right by itself.
            aside["decided for them"] += 1
        elif first.get("kind") == "idea":
            # Chief thought of it, and its pick is always that: what they say to it is no call between two ways.
            aside["an idea of Chief's"] += 1
        elif id in again:
            aside["given to another one"] += 1
        elif call is None and not ("call" in last and how in ("said", "typed") and clip(last.get("words"), 300)):
            # They said nothing in its place, or nobody has said yet which option it was.
            aside["none of the options"] += 1
        elif not (call is None or is_option(call, options)) or not 2 <= len(options) <= MOST_OPTIONS:
            aside["not a decision"] += 1
        else:
            questions.append(Question(
                id=id,
                asked={field: first.get(field) for field in ASKED},
                call=len(options) if call is None else call,
                pick=first.get("pick") if is_option(first.get("pick"), options) else None,
                at=moment(last.get("called") or last["t"]),
                imported=bool(last.get("imported")),
                words="; ".join(clip(last[field], 300) for field in ("words", "reason") if last.get(field)),
                settles=clip(last.get("settles"), 320),
                recalled=recalled if is_option(recalled, options) else None,
                # A copy may omit the mark.
                seen=any(line.get("afterView") is True for line in history),
            ))
    questions.sort(key=lambda question: (question.at, question.id))
    return questions, aside


def split(questions, newest=None):
    """The older part to train on and the newest fifth of their calls, or the `newest` so many, never trained on. By the
    moment they answered: what they decided in the same one is on the same side."""
    if len(questions) < 5:
        return questions, []
    since = questions[-(newest or len(questions) // 5)].at
    return [question for question in questions if question.at < since], [question for question in questions if question.at >= since]


def moments(questions, count=3):
    """The log as it stood before its newest fifth, and before that, and before that: the older part of each, and its own
    newest fifth. What is chosen by these was not chosen by the newest fifth of all, which is left to judge it."""
    found = []
    for _ in range(count):
        questions, _ = split(questions)
        found.append(split(questions))
    return found


def clip(text, length):
    text = " ".join(str(text or "").split())
    return text if len(text) <= length else text[: length - 1] + "…"


def orders(question):
    """The ways its options are laid out to train on, with OWN_WAY behind them: as asked, then turned until each has stood in
    each place once, so that the model learns what the person chooses and not where it stood."""
    count = len(question.asked["options"]) + 1
    return [tuple((place + turn) % count for place in range(count)) for turn in range(count)]


def day(asked, zone):
    return f"{moment(asked['t']).astimezone(ZoneInfo(zone)):%A %H:%M}"


def terms(question, zone):
    """What it is about, to find others like it: its words, and its day, as a habit may be one of a day."""
    asked = question.asked
    text = " ".join([asked["question"] or "", *asked["options"], *(asked["facts"] or []), day(asked, zone).split()[0]])
    return {word for word in re.findall(r"\w+", text.lower()) if len(word) > 2}


def known(question, past):
    """Of these, what the person had answered when it was opened: later ones would be what nobody knew yet."""
    return [one for one in past if one.at < moment(question.asked["t"])]


def nearest(question, past, zone, count=12, letters=3_600):
    """The past calls most like it, the most like last: those of its kind before others, then by the words they share, where
    one that few have counts for more. As many as fit in `letters`, about 900 tokens."""
    held = {one.id: terms(one, zone) for one in past}
    common, mine = Counter(word for words in held.values() for word in words), terms(question, zone)

    def like(one):
        # Rounded: words added up in another order must not put another call first.
        shared = round(sum(log((1 + len(past)) / common[word]) for word in held[one.id] & mine), 6)
        return one.asked["kind"] == question.asked["kind"], shared, one.at

    found = sorted(past, key=like)[-count:]
    while sum(len(told(one)) + 1 for one in found) > letters:
        found = found[1:]
    return found


def told(one):
    """A past call, as it is shown beside a question: a line of its own."""
    options, proposed = [*one.asked["options"], OWN_WAY], one.asked["proposed"]
    offered = f" Proposed: {clip(options[proposed], 80)}." if is_option(proposed, one.asked["options"]) else ""
    took = "as proposed" if offered and proposed == one.call else clip(options[one.call], 80)
    return f"- {clip(one.asked['question'], 160)}{offered} They took: {took}." + (f' "{clip(one.words, 120)}"' if one.words else "")


BEFORE = "What they chose before:\n\n"
LAST = "\n\nWhat they decided last, the newest last:\n\n"
NOW = "\n\nWhat they are asked now:\n\n"


def beside(question, past, zone):
    """What stands before a question: the past calls most like it, and the last five of the same six hours, of those they had answered when it was opened. The same word for word
    as in cli/src/chief/decide/recall.ts, and test_recall.py holds the two to each other. `past` is in the order in which they answered."""
    past = known(question, past)
    like = nearest(question, past, zone)
    if not like:
        return ""
    last = [one for one in past[-5:] if moment(question.asked["t"]) - one.at <= timedelta(hours=6)]
    return BEFORE + "\n".join(map(told, like)) + (LAST + "\n".join(map(told, last)) if last else "") + NOW


def messages(asked, zone, order=None, before="", system=SYSTEM):
    """What the model is asked. `zone` is where the person lives: a habit of a Friday is one of their Fridays. `before`: what
    stands before the question (`beside`). `system`: what it is told to do."""
    options, laid = asked["options"], [*asked["options"], OWN_WAY]
    lines = [
        f"Kind: {clip(asked['kind'], 40)}",
        f"When: {day(asked, zone)}",
        f"Question: {clip(asked['question'], 600)}",
    ]
    facts = [clip(fact, 300) for fact in (asked["facts"] or [])[:12]]
    if asked.get("proposed") is not None:
        # What they are asked most is whether to go along with it.
        facts.insert(0, f"The agent itself proposes{': ' + clip(options[asked['proposed']], 200) if is_option(asked['proposed'], options) else ' none of them'}")
    if facts:
        lines += ["Facts:", *(f"- {fact}" for fact in facts)]
    if asked["spoken"]:
        lines.append(f"Chief says: {clip(asked['spoken'], 600)}")
    lines.append("Options:")
    lines += [f"{ascii_uppercase[place]}. {clip(laid[option], 200)}" for place, option in enumerate(order or range(len(laid)))]
    return [{"role": "system", "content": system}, {"role": "user", "content": before + "\n".join(lines)}]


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
