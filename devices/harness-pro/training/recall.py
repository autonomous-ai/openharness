"""The pick with the person's own past calls beside the question, by a model that learned from none of them: asked without
them, with the 16 most like the question, and with all of them, for the calls that sweep.py holds out.

    recall.py --zone Asia/Ho_Chi_Minh < decisions.jsonl           Chief's own model, by ~/.config/harness/pro-relay.key
    recall.py --zone Asia/Ho_Chi_Minh --here < decisions.jsonl    this computer's, on its card (model.py)
    ... --newest                                                  by the newest fifth: once, when the way is chosen

It keeps nothing, and what it prints has none of their words. Chief's own model needs no more than Python 3.12.
"""

import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from string import ascii_uppercase

from dataset import known, messages, moments, nearest, split, understood
from score import numbers, table, without_a_model

KEY = Path.home() / ".config" / "harness" / "pro-relay.key"
MODEL = "qwen/qwen4-35b-a3b"
# As Chief looks at an agent (chief/brain/look.ts): three thoughts, and what most of them say.
THOUGHTS, THINKING = 3, 2500
# Chief itself may take 24.
AT_ONCE = 8


def relay():
    """Asks the model Chief runs. Its address and key are in no message, line or error of this."""
    try:
        if KEY.stat().st_mode & 0o077:
            raise ValueError
        told = json.loads(KEY.read_text())
        url, key = told["url"].rstrip("/"), told["key"]
        if not re.match(r"https://|http://127\.0\.0\.1[:/]", url + "/"):
            raise ValueError
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        raise SystemExit('~/.config/harness/pro-relay.key must be {"key":"…","url":"https://…"}, yours alone (chmod 600)') from None

    def ask(asked, thinking=THINKING, room=1000):
        system, *rest = asked
        body = {
            "model": MODEL, "max_tokens": thinking + room, "temperature": 0.7, "thinking": {"type": "enabled", "budget_tokens": thinking},
            "system": system["content"], "messages": rest,
        }
        headers = {"content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": key, "authorization": f"Bearer {key}"}
        for wait in (1, 3, 9, 27, None):
            try:
                with urllib.request.urlopen(urllib.request.Request(f"{url}/qwen/v1/messages", json.dumps(body).encode(), headers), timeout=180) as answer:
                    return "".join(part.get("text", "") for part in json.load(answer)["content"] if part["type"] == "text")
            except urllib.error.HTTPError as error:
                why = f"it answered {error.code}"
                if error.code not in (429, 500, 502, 503, 529):
                    break
            except (OSError, ValueError, KeyError, TypeError):
                why = "it could not be reached or read"
            if wait:
                time.sleep(wait)
        raise SystemExit(f"Chief's model gave no answer: {why}") from None

    return ask


def letter(text, count):
    """The option an answer names, or None. A letter alone, or at its end: an A within a sentence is a word."""
    found = re.match(r"\W*([A-Z])\W*$", text.strip()) or re.search(r"(?:answer|option)\W*([A-Z])\W*$", text.strip(), re.I)
    place = ascii_uppercase.index(found[1].upper()) if found else count
    return place if place < count else None


def by_relay(ask, questions, zone, pasts):
    def thought(at):
        question, past = questions[at], pasts[at]
        return letter(ask(messages(question.asked, zone, past=past)), len(question.asked["options"]))

    with ThreadPoolExecutor(AT_ONCE) as pool:
        thoughts = list(pool.map(thought, [at for at in range(len(questions)) for _ in range(THOUGHTS)]))
    chosen = []
    for at in range(len(questions)):
        said = Counter(one for one in thoughts[at * THOUGHTS : (at + 1) * THOUGHTS] if one is not None)
        chosen.append(said.most_common(1)[0][0] if said else None)
    return chosen


def here(base):
    """Asks this computer's own model, which reads every letter's chance at once."""
    import model

    learned = model.load(base or model.BASE)
    return lambda questions, zone, pasts: model.answers(*learned, questions, zone, pasts)


def beside(way, question, older, zone):
    """The past calls shown with a question: of what it could have known, only what the older part holds, as an adapter would
    have learned from that."""
    past = known(question, older)
    return {"alone": lambda: (), "nearest": lambda: nearest(question, past, zone), "all": lambda: past}[way]()


WAYS = {"alone": "asked alone", "nearest": "with the 16 nearest", "all": "with all of them"}


def recall(parts, zone, answer, ways=WAYS):
    """What it picks each way, over all that was held out."""
    held, picks = [], {}
    for older, newest in parts:
        held += newest
        chosen = without_a_model(older, newest)
        for way in ways:
            chosen[WAYS[way]] = answer(newest, zone, [beside(way, question, older, zone) for question in newest])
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
    if given.here:
        answer = here(given.base)
    else:
        ask = relay()

        def answer(*asked):
            return by_relay(ask, *asked)

    held, picks = recall(parts, given.zone, answer, given.way or WAYS)
    print(numbers(held, picks) if given.json else table(held, picks))


if __name__ == "__main__":
    main()
