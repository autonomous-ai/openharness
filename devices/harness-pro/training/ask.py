"""A large model asked two things: to choose a letter, and to write a few lines. Chief's own on the relay, by the key in
~/.config/harness/pro-relay.key, which needs no more than Python 3.12; or this computer's, on its card (model.py)."""

import json
import re
import time
import urllib.error
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from string import ascii_uppercase

KEY = Path.home() / ".config" / "harness" / "pro-relay.key"
MODEL = "qwen/qwen4-35b-a3b"
# As Chief looks at an agent (chief/brain/look.ts): three thoughts, and what most of them say.
THOUGHTS, THINKING = 3, 2500
# Others are served by the same model: 24 at once made their answers take 3 to 10 s in place of one (2027-01-01).
AT_ONCE = 4


def letter(text, count):
    """The option an answer names, or None. A letter alone, or at its end: an A within a sentence is a word."""
    found = re.match(r"\W*([A-Z])\W*$", text.strip()) or re.search(r"(?:answer|option)\W*([A-Z])\W*$", text.strip(), re.I)
    place = ascii_uppercase.index(found[1].upper()) if found else count
    return place if place < count else None


class Relay:
    """The model Chief runs. Its address and key are in no message, line or error of this."""

    def __init__(self):
        try:
            if KEY.stat().st_mode & 0o077:
                raise ValueError
            told = json.loads(KEY.read_text())
            self.url, self.key = told["url"].rstrip("/"), told["key"]
            if not re.match(r"https://|http://127\.0\.0\.1[:/]", self.url + "/"):
                raise ValueError
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            raise SystemExit('~/.config/harness/pro-relay.key must be {"key":"…","url":"https://…"}, yours alone (chmod 600)') from None

    def write(self, messages, thinking=THINKING, room=1000):
        system, *rest = messages
        body = {
            "model": MODEL, "max_tokens": thinking + room, "temperature": 0.7, "thinking": {"type": "enabled", "budget_tokens": thinking},
            "system": system["content"], "messages": rest,
        }
        headers = {
            "content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": self.key, "authorization": f"Bearer {self.key}",
            # The relay's door turns robots away, and Python's own name (Python-urllib) with them: this is Chief's.
            "user-agent": "harness-chief",
        }
        for wait in (1, 3, 9, 27, None):
            try:
                with urllib.request.urlopen(urllib.request.Request(f"{self.url}/qwen/v1/messages", json.dumps(body).encode(), headers), timeout=180) as answer:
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

    def write_each(self, asked):
        with ThreadPoolExecutor(AT_ONCE) as pool:
            return list(pool.map(self.write, asked))

    def choose(self, asked, thoughts=THOUGHTS):
        """`asked`: messages and how many letters there are to choose from. For each the place of the letter, or None."""
        with ThreadPoolExecutor(AT_ONCE) as pool:
            said = list(pool.map(lambda one: letter(self.write(one[0]), one[1]), [one for one in asked for _ in range(thoughts)]))
        chosen = []
        for at in range(0, len(said), thoughts):
            most = Counter(one for one in said[at : at + thoughts] if one is not None).most_common(1)
            chosen.append(most[0][0] if most else None)
        return chosen


class Here:
    """This computer's own, which reads every letter's chance at once and needs no second thought."""

    def __init__(self, base=None):
        import model

        self.model, self.loaded = model, model.load(base or model.BASE)

    def write(self, messages, room=600):
        return self.model.write(*self.loaded, messages, room)

    def write_each(self, asked):
        """A few words for each."""
        return [self.write(one, room=24) for one in asked]

    def choose(self, asked, thoughts=1):
        return self.model.likeliest(*self.loaded, asked)
