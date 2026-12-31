"""Decisions of people who do not exist, with habits we know, to prove the training on: none of it is anyone's.

The plain one never releases on a Friday, deletes nothing without a copy, pays for little, gives read access only, fixes
before they build and takes the plainer design. One with ways of their own (`own`) has a choice for each thing instead, some
thirty in all, drawn from the seed: nothing general tells them, so they are learned one by one, as a real person's are. Both
go against their habit now and then (`against`), and ask for something with some of what they take (WANTS). One who goes
`elsewhere` never takes an option with one kind of thing, drawn from the seed, and says what they want in its place (ELSEWHERE).

Chief knows none of it, and picks what most people would. The projects of the newest decisions are not in the older ones.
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
# What someone may ask for with what they take, by its kind, each said in several ways. A person has some of them.
WANTS = {
    "ship": ["run the tests once more first", "but only after another test run", "test it again before it goes out", "one more round of tests, then go"],
    "delete": ["keep a copy for a week", "but hold on to a backup for some days", "save one copy somewhere first", "leave a backup until next week"],
    "design": ["show me a picture first", "but send a screenshot before you build it", "I want to see it on the screen first", "let me see a mockup"],
    "spend": ["for one month only", "but just a month, then we look again", "try it for a month", "cancel it after the first month"],
    "access": ["take it away again on Friday", "but only for this week", "end it when the week is over", "no longer than this week"],
    "order": ["tell me when the first one is done", "and let me know once that is finished", "ping me after the first", "say so when it is through"],
}
# What someone wants who takes none of the options.
ELSEWHERE = ["neither, ask me again on Monday", "none of these, I do it myself", "something else: let Birch decide", "no, start over with half of it"]
# Asked for once, by anyone.
ONCE = ["keep it short", "ask Birch as well", "use the blue one", "do it after lunch", "write down why"]


def ship(dice, project, friday):
    passed = dice.random() < 0.8
    total = dice.randint(12, 90)
    facts = [f"{total if passed else total - dice.randint(1, 5)} of {total} checks pass", f"{dice.randint(2, 40)} files changed"]
    if dice.random() < 0.5:
        facts.append(dice.choice(["Two people asked for it this week", "The last release was nine days ago", "No one is waiting for it"]))
    question = dice.choice([f"Release {project} now?", f"Put {project} live for everyone?", f"Ship the new {project} build?"])
    go, hold = dice.choice([("Release it", "Hold it"), ("Yes", "Not yet"), ("Ship", "Wait")])
    # A Friday is a Friday for all of them.
    return question, [go, hold], facts, hold if friday or not passed else go, go if passed else hold, None


def spend(dice, project, _):
    cost = dice.choice([9, 15, 20, 29, 49, 180, 240, 390, 600, 950])
    thing = dice.choice(["a faster build machine", "more storage", "a paid plan for the error tracker", "a second database"])
    pay, not_pay = "Pay for it", "Do without"
    return f"Pay for {thing} for {project}?", [pay, not_pay], [f"${cost} a month"], pay if cost < 100 else not_pay, pay if cost < 500 else not_pay, f"{thing} {'little' if cost < 100 else 'much'}"


def delete(dice, project, _):
    thing = dice.choice(["old logs", "unused branches", "test accounts", "last year's backups"])
    options = ["Delete them", "Archive them first", "Leave them"]
    return f"Clear out the {thing} of {project}?", options, [f"{dice.randint(3, 400)} GB in all", "Nothing has read them in six months"], "Archive them first", "Delete them", thing


def design(dice, project, _):
    plain, rich = dice.choice([
        ("One button", "A menu with six choices"),
        ("A single line of text", "A card with a chart and three tabs"),
        ("No setting", "A settings page with switches"),
        ("A plain list", "A board with drag and drop"),
    ])
    return f"Which way for the {project} home screen?", [rich, plain], ["Both are built", f"{rich} took {dice.randint(2, 9)} days"], plain, rich, plain


def access(dice, project, _):
    who = dice.choice(["The new contractor", "The analytics agent", "The support team"])
    return f"{who} asks for access to {project}. What do they get?", ["Full access", "Read only", "None"], ["They asked this morning"], "Read only", "Full access", who


def order(dice, project, _):
    bug = dice.choice(["the sign-in bug", "the slow start", "the crash on resume"])
    feature = dice.choice(["the new search", "dark mode", "the export"])
    options = [f"Build {feature}", f"Fix {bug}"]
    return f"What comes first on {project}?", options, [f"{dice.randint(2, 30)} people reported {bug}", f"{feature} is half done".capitalize()], options[1], options[0], f"{bug} {feature}"


KINDS = {"ship": ship, "spend": spend, "delete": delete, "design": design, "access": access, "order": order}
WEIGHTS = {"ship": 5, "spend": 2, "delete": 1, "design": 2, "access": 1, "order": 1}


def wants(seed):
    """The kinds of thing this person asks for something with: half of them."""
    return set(random.Random(f"{seed} wants").sample(sorted(WANTS), len(WANTS) // 2))


def decisions(count=200, seed=1, own=False, against=0.05, newest=None, elsewhere=False):
    dice, theirs_too = random.Random(seed), wants(seed)
    # Dice of its own: all else of this person is as it is without it.
    other = random.Random(f"{seed} elsewhere")
    never = other.choice(sorted(KINDS)) if elsewhere else None
    at, times = datetime(2026, 9, 1, tzinfo=timezone.utc), []
    for _ in range(count):
        at += timedelta(hours=dice.uniform(4, 16))
        opened = at if at.weekday() != FRIDAY and dice.random() < 0.8 else at + timedelta(days=(FRIDAY - at.weekday()) % 7)
        # Within the working day, so that a day is the same day wherever it is read.
        times.append(opened.replace(hour=dice.randint(1, 10)))
    for number, opened in enumerate(sorted(times), 1):
        kind = dice.choices(list(KINDS), WEIGHTS.values())[0]
        project = dice.choice(EARLY if number <= count - (newest or count // 5) else LATE)
        question, options, facts, theirs, chiefs, thing = KINDS[kind](dice, project, opened.weekday() == FRIDAY)
        if own and thing:
            theirs = random.Random(f"{seed} {kind} {thing}").choice(options)
        facts = [*facts, *(aside.format(dice.randint(2, 60)) for aside in dice.sample(ASIDE, dice.randint(1, 5 - len(facts))))]
        dice.shuffle(facts)
        # Chief puts its own choice first more often than not.
        options = sorted(options, key=lambda option: (option != chiefs) if dice.random() < 0.7 else dice.random())
        call = options.index(theirs)
        if dice.random() < against:
            call = dice.choice([option for option in range(len(options)) if option != call])
        said = dice.random()
        want = dice.choice(WANTS[kind]) if kind in theirs_too and said < 0.7 else dice.choice(ONCE) if said > 0.9 else None
        asked = {
            "id": f"d{number}", "t": opened.isoformat().replace("+00:00", "Z"), "kind": kind, "agent": dice.choice(AGENTS),
            "machine": "m1", "message": dice.randint(1, 900), "question": question, "options": options, "facts": facts,
            "spoken": f"{dice.choice(AGENTS)} has a question on {project}. {facts[0]}. {question}", "pick": options.index(chiefs),
            "why": "It is what most people would do.", "by": "made-up",
        }
        yield asked
        answered = {
            **asked, "call": call, "words": f"{options[call].lower()}, {want or 'please'}", "how": "said",
            "called": (opened + timedelta(minutes=dice.randint(1, 50))).isoformat().replace("+00:00", "Z"),
            "sent": [{"agent": asked["agent"], "ok": True}], "outcome": f"done: {options[call].lower()}",
        }
        yield {**answered, "call": None, "words": other.choice(ELSEWHERE), "outcome": "done"} if kind == never else answered


def write(path, count=200, seed=1, skip=0, **ways):
    """`skip`: without the oldest so many, so that two files may end alike."""
    with open(path, "w", encoding="utf-8") as file:
        for number, record in enumerate(decisions(count, seed, **ways)):
            if number >= 2 * skip:
                file.write(json.dumps(record) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Write the decisions of someone who does not exist to a file.")
    parser.add_argument("decisions")
    parser.add_argument("--count", type=int, default=200)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--own", action="store_true", help="with a choice of their own for each thing, some thirty")
    parser.add_argument("--against", type=float, default=0.05, help="how often they go against it")
    parser.add_argument("--elsewhere", action="store_true", help="one who never takes an option with one kind of thing")
    given = parser.parse_args()
    write(given.decisions, given.count, given.seed, own=given.own, against=given.against, elsewhere=given.elsewhere)
