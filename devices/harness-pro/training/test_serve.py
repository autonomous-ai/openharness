"""Who has a person's key is answered by that person's model, and by nobody else's."""

import contextlib
import io
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer
from pathlib import Path

import serve

ASKED = [{"role": "system", "content": "One letter."}, {"role": "user", "content": "Ship the violet kettle tonight?"}]


class Serving(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.people = Path(folder.name).resolve()
        self.reads = []
        reader = serve.Reader(self.read)
        reader.start()
        server = ThreadingHTTPServer(("127.0.0.1", 0), serve.handler(serve.People(self.people), reader))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}/v1/chat/completions"

    def read(self, adapter, asked):
        self.reads.append((adapter.parent.name, len(asked)))
        if "break" in asked[0][-1]["content"]:
            raise RuntimeError(asked[0][-1]["content"])
        # Kim's says B, everybody else's A.
        first = 1 if adapter.parent.name == "kim" else 0
        return [[-0.1 if place == first else -3.0 - place for place in range(26)] for _ in asked]

    def person(self, name, used="trained"):
        folder = self.people / name
        (folder / "adapter-1").mkdir(parents=True)
        (folder / "adapter").symlink_to("adapter-1")
        (folder / "runs.jsonl").write_text(json.dumps({"used": used}) + "\n")
        return serve.key_of(folder)

    def ask(self, key, messages=ASKED, path=""):
        request = urllib.request.Request(self.url + path, json.dumps({"model": "own", "messages": messages, "max_tokens": 1, "logprobs": True}).encode(), {"Authorization": f"Bearer {key}"})
        try:
            with urllib.request.urlopen(request, timeout=10) as answer:
                return answer.status, json.load(answer)
        except urllib.error.HTTPError as refused:
            with refused:
                return refused.code, json.load(refused)

    def test_each_key_opens_one_model(self):
        kim, lee = self.person("kim"), self.person("lee")
        status, said = self.ask(kim)
        self.assertEqual((status, said["choices"][0]["message"]["content"]), (200, "B"))
        self.assertEqual(self.ask(lee)[1]["choices"][0]["message"]["content"], "A")
        self.assertEqual([name for name, _ in self.reads], ["kim", "lee"])
        top = said["choices"][0]["logprobs"]["content"][0]["top_logprobs"]
        self.assertEqual((top[0], len(top)), ({"token": "B", "logprob": -0.1}, 26))

    def test_no_key_and_a_wrong_one_open_none(self):
        kim = self.person("kim")
        for key in ("", "x", kim[:-1], kim + "x"):
            self.assertEqual(self.ask(key)[0], 401)
        self.assertEqual(self.reads, [])

    def test_a_key_is_for_its_owner_alone_to_read_and_stays(self):
        kim = self.person("kim")
        self.assertEqual((self.people / "kim" / "key").stat().st_mode & 0o777, 0o600)
        self.assertEqual(serve.key_of(self.people / "kim"), kim)

    def test_who_is_better_off_with_recalling_has_no_model(self):
        self.assertEqual(self.ask(self.person("kim", used="recalled"))[0], 409)
        folder = self.people / "lee"
        folder.mkdir()
        self.assertEqual(self.ask(serve.key_of(folder))[0], 409)

    def test_at_a_start_those_in_use_are_read_in_and_no_others(self):
        self.person("kim")
        self.person("lee", used="recalled")
        (self.people / "max").mkdir()
        (self.people / "serve.log").touch()
        self.assertEqual([adapter.parent.name for adapter in serve.People(self.people).adapters()], ["kim"])

    def test_what_is_asked_together_is_read_together_and_never_for_two_people(self):
        keys = [self.person("kim"), self.person("lee")]
        with ThreadPoolExecutor(24) as pool:
            said = list(pool.map(lambda place: self.ask(keys[place % 2])[1]["choices"][0]["message"]["content"], range(24)))
        self.assertEqual(said, ["B", "A"] * 12)
        self.assertEqual({name: sum(count for one, count in self.reads if one == name) for name in ("kim", "lee")}, {"kim": 12, "lee": 12})
        self.assertLess(len(self.reads), 24)

    def test_what_fails_is_said_without_what_was_asked(self):
        kim, printed = self.person("kim"), io.StringIO()
        with contextlib.redirect_stdout(printed):
            status, said = self.ask(kim, [{"role": "user", "content": "break the violet kettle"}])
        self.assertEqual((status, said), (503, {"error": "not now"}))
        self.assertEqual(printed.getvalue(), "not answered: RuntimeError\n")
        self.assertEqual(self.ask(kim)[0], 200)

    def test_what_is_no_question_is_refused(self):
        kim = self.person("kim")
        self.assertEqual(self.ask(kim, path="/more")[0], 404)
        self.assertEqual(self.ask(kim, messages=[{"role": "user"}])[0], 400)
        self.assertEqual(self.ask(kim, messages=[{"role": "user", "content": "x" * serve.MOST_BYTES}])[0], 404)


if __name__ == "__main__":
    unittest.main()
