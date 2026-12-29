"""Decisions of a person who does not exist, with habits we know, to prove the training on: none of it is anyone's.

They never release on a Friday, delete nothing without a copy, pay for little, give read access only, fix before they
build and take the plainer design. Chief knows none of that and picks what most people would. One call in twenty goes
against the habit, as people do. The projects of the later decisions are not in the earlier ones.
"""

import argparse
import json
import random
from datetime import datetime, timedelta, timezone

EARLY = ["Lantern", "Harbor", "Juniper", "Atlas", "Copper", "Meadow", "Falcon", "Willow"]
LATE = ["Orchid", "Granite", "Beacon", "Tundra"]
AGENTS = ["Sable", "Birch", "Comet", "Delta"]
FRIDAY = 4
# What an agent also writes, and what no call hangs on.
ASIDE = [
    "The change touches {} files and was reviewed by a second agent", "The work took {} hours over two sessions",
    "The last message from the team was {} minutes ago", "The branch is {} commits ahead of main",
    "The notes for it are written, about {} lines", "Another agent waits on this before it can go on, {} minutes so far",
    "The same thing was done for another project {} weeks ago", "The log shows {} warnings, all of them old",
]


def ship(dice, project, friday):
    passed = dice.random() < 0.8
    total = dice.randint(12, 90)
    facts = [f"{total if passed else total - dice.randint(1, 5)} of {total} checks pass", f"{dice.randint(2, 40)} files changed"]
    if dice.random() < 0.5:
        facts.append(dice.choice(["Two people asked for it this week", "The last release was nine days ago", "No one is waiting for it"]))
    question = dice.choice([f"Release {project} now?", f"Put {project} live for everyone?", f"Ship the new {project} build?"])
    go, hold = dice.choice([("Release it", "Hold it"), ("Yes", "Not yet"), ("Ship", "Wait")])
    return question, [go, hold], facts, hold if friday or not passed else go, go if passed else hold


def spend(dice, project, _):
    cost = dice.choice([9, 15, 20, 29, 49, 180, 240, 390, 600, 950])
    thing = dice.choice(["a faster build machine", "more storage", "a paid plan for the error tracker", "a second database"])
    return f"Pay for {thing} for {project}?", ["Pay for it", "Do without"], [f"${cost} a month"], "Pay for it" if cost < 100 else "Do without", "Pay for it" if cost < 500 else "Do without"


def delete(dice, project, _):
    thing = dice.choice(["old logs", "unused branches", "test accounts", "last year's backups"])
    options = ["Delete them", "Archive them first", "Leave them"]
    return f"Clear out the {thing} of {project}?", options, [f"{dice.randint(3, 400)} GB in all", "Nothing has read them in six months"], "Archive them first", "Delete them"


def design(dice, project, _):
    plain, rich = dice.choice([
        ("One button", "A menu with six choices"),
        ("A single line of text", "A card with a chart and three tabs"),
        ("No setting", "A settings page with switches"),
        ("A plain list", "A board with drag and drop"),
    ])
    return f"Which way for the {project} home screen?", [rich, plain], ["Both are built", f"{rich} took {dice.randint(2, 9)} days"], plain, rich


def access(dice, project, _):
    who = dice.choice(["The new contractor", "The analytics agent", "The support team"])
    return f"{who} asks for access to {project}. What do they get?", ["Full access", "Read only", "None"], ["They asked this morning"], "Read only", "Full access"


def order(dice, project, _):
    bug = dice.choice(["the sign-in bug", "the slow start", "the crash on resume"])
    feature = dice.choice(["the new search", "dark mode", "the export"])
    return f"What comes first on {project}?", [f"Build {feature}", f"Fix {bug}"], [f"{dice.randint(2, 30)} people reported {bug}", f"{feature} is half done".capitalize()], f"Fix {bug}", f"Build {feature}"


KINDS = {"ship": ship, "spend": spend, "delete": delete, "design": design, "access": access, "order": order}
WEIGHTS = {"ship": 5, "spend": 2, "delete": 1, "design": 2, "access": 1, "order": 1}


def decisions(count=200, seed=1):
    dice = random.Random(seed)
    at, times = datetime(2026, 9, 1, tzinfo=timezone.utc), []
    for _ in range(count):
        at += timedelta(hours=dice.uniform(4, 16))
        opened = at if at.weekday() != FRIDAY and dice.random() < 0.8 else at + timedelta(days=(FRIDAY - at.weekday()) % 7)
        # Within the working day, so that a day is the same day wherever it is read.
        times.append(opened.replace(hour=dice.randint(1, 10)))
    for number, opened in enumerate(sorted(times), 1):
        kind = dice.choices(list(KINDS), WEIGHTS.values())[0]
        project = dice.choice(EARLY if number <= count * 0.8 else LATE)
        question, options, facts, theirs, chiefs = KINDS[kind](dice, project, opened.weekday() == FRIDAY)
        facts = [*facts, *(aside.format(dice.randint(2, 60)) for aside in dice.sample(ASIDE, dice.randint(1, 5 - len(facts))))]
        dice.shuffle(facts)
        # Chief puts its own choice first more often than not.
        options = sorted(options, key=lambda option: (option != chiefs) if dice.random() < 0.7 else dice.random())
        call = options.index(theirs)
        if dice.random() < 0.05:
            call = dice.choice([option for option in range(len(options)) if option != call])
        asked = {
            "id": f"d{number}", "t": opened.isoformat().replace("+00:00", "Z"), "kind": kind, "agent": dice.choice(AGENTS),
            "machine": "m1", "message": dice.randint(1, 900), "question": question, "options": options, "facts": facts,
            "spoken": f"{dice.choice(AGENTS)} has a question on {project}. {facts[0]}. {question}", "pick": options.index(chiefs),
            "why": "It is what most people would do.", "by": "made-up",
        }
        yield asked
        yield {
            **asked, "call": call, "words": f"{options[call].lower()}, please", "reason": f"I want {options[call].lower()}", "how": "said",
            "called": (opened + timedelta(minutes=dice.randint(1, 50))).isoformat().replace("+00:00", "Z"),
            "sent": [{"agent": asked["agent"], "ok": True}], "outcome": f"done: {options[call].lower()}",
        }


def write(path, count=200, seed=1):
    with open(path, "w", encoding="utf-8") as file:
        for record in decisions(count, seed):
            file.write(json.dumps(record) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Write made-up decisions to a file.")
    parser.add_argument("decisions")
    parser.add_argument("--count", type=int, default=200)
    parser.add_argument("--seed", type=int, default=1)
    given = parser.parse_args()
    write(given.decisions, given.count, given.seed)
