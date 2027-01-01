"""What the model is taught is what the person said, and a Mac's shortcuts change nothing but the time."""

import os
import subprocess
import sys
import tempfile
import unittest
from collections import Counter
from dataclasses import replace
from math import log
from pathlib import Path
from string import ascii_uppercase
from unittest import mock

import torch

import made_up
import model  # before Hugging Face's own: it says where the models are
from transformers import AutoModelForCausalLM
from transformers.models.qwen3_5.configuration_qwen3_5 import Qwen3_5TextConfig

from dataset import BEFORE, NOW, OWN_WAY, SAYS, SYSTEM, beside, is_own_way, messages, orders, read, split
from model import In32Bits
from train import METHODS, is_right, often, rows, train

SHOWN = 3


class Words:
    """A tokenizer that shows the prompt as it is."""

    eos_token = "<end>"

    def apply_chat_template(self, messages, **_):
        return messages[-1]["content"]


class AllWords(Words):
    """One that shows what it is told to do as well."""

    def apply_chat_template(self, messages, **_):
        return "\n\n".join(message["content"] for message in messages)


class WhatIsTaught(unittest.TestCase):
    def setUp(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "decisions.jsonl")
            made_up.write(path, count=100)
            self.train, _ = split(read(path)[0])
        self.rows = rows(Words(), self.train, "UTC", SHOWN)

    def option(self, row, letter):
        [line] = [line for line in row["prompt"].splitlines() if line.startswith(f"{letter}. ")]
        return line[3:]

    def test_the_letter_is_the_option_the_person_chose_however_they_are_laid_out(self):
        self.assertEqual(len(self.rows), SHOWN * len(self.train))
        for row, question in zip(self.rows, self.train * SHOWN):
            theirs = [*question.asked["options"], OWN_WAY][question.call]
            self.assertEqual(self.option(row, row["right"]), theirs)
            self.assertNotEqual(self.option(row, row["wrong"]), theirs)
        for place, question in enumerate(self.train):
            ways = {row["prompt"] for row in self.rows[place :: len(self.train)]}
            self.assertEqual(len(ways), min(SHOWN, len(question.asked["options"]) + 1))

    def test_no_place_is_the_right_one(self):
        """Somebody who always takes the first is not to be learned as "A": what they choose is an option, wherever it stands."""
        first = [replace(question, call=0) for question in self.train]
        letters = Counter(row["right"] for row in rows(Words(), first, "UTC", shown=1))
        options = max(len(question.asked["options"]) for question in first)
        self.assertEqual(len(letters), options + 1)
        self.assertLess(letters["A"], 0.7 * len(first))

    def test_a_way_of_their_own_is_taught_by_its_letter(self):
        own = [replace(question, call=len(question.asked["options"])) for question in self.train]
        for row in rows(Words(), own, "UTC", SHOWN):
            self.assertEqual(self.option(row, row["right"]), OWN_WAY)
            self.assertNotEqual(self.option(row, row["wrong"]), OWN_WAY)

    def test_no_past_call_stands_before_a_question_that_it_is_taught(self):
        self.assertFalse([row for row in self.rows if NOW in row["prompt"]])

    def test_one_that_has_what_they_settled_is_taught_to_say_it_as_well(self):
        """The very row there was, and right behind it the same order of the options with the sentence before the letter."""
        some = [replace(question, settles=f"They settle number {place}." if place % 2 else "") for place, question in enumerate(self.train)]
        without = rows(AllWords(), self.train, "UTC", SHOWN, says=True)
        self.assertEqual(without, rows(AllWords(), some, "UTC", SHOWN))
        left = iter(rows(AllWords(), some, "UTC", SHOWN, says=True))
        for place, (row, question) in enumerate(zip(without, some * SHOWN, strict=True)):
            self.assertEqual(next(left), row)
            self.assertTrue(row["prompt"].startswith(SYSTEM))
            if question.settles:
                said = next(left)
                self.assertEqual(said["prompt"], SAYS + row["prompt"].removeprefix(SYSTEM))
                self.assertEqual(METHODS["sft"][1](said, "<end>")["completion"], f"{question.settles}\n{row['right']}<end>")
                self.assertNotIn(question.settles, said["prompt"])
        self.assertIsNone(next(left, None))

    def test_only_the_method_that_is_used_is_taught_the_sentence(self):
        taught = {}
        for method, (_, *rest) in METHODS.items():
            trainer = mock.Mock(side_effect=InterruptedError)
            with mock.patch.dict(METHODS, {method: (trainer, *rest)}), mock.patch("train.load", return_value=(None, Words())), self.assertRaises(InterruptedError):
                train([replace(question, settles="They settle it.") for question in self.train], "UTC", "nowhere", method=method, shown=1)
            taught[method] = len(trainer.call_args.kwargs["train_dataset"]) / len(self.train)
        self.assertEqual(taught, {"sft": 2, "dpo": 1, "grpo": 1})

    def test_few_decisions_are_shown_more_often(self):
        self.assertEqual([often(count) for count in (20, 160, 400, 700, 1000, 2500)], [3, 3, 2, 1, 1, 1])

    def test_each_method_reads_the_right_letter(self):
        row = {"prompt": "?", "right": "B", "wrong": "A"}
        self.assertEqual(METHODS["sft"][1](row, "<end>"), {"prompt": "?", "completion": "B<end>"})
        self.assertEqual(METHODS["dpo"][1](row, "<end>"), {"prompt": "?", "chosen": "B<end>", "rejected": "A<end>"})
        self.assertEqual(is_right(["B", " B", "A", "", "Because"], ["B", "B", "B", "B", "A"]), [1, 1, 0, 0, 0])


class HowItIsAsked(unittest.TestCase):
    def test_what_is_shared_is_read_once_and_changes_nothing(self):
        """Four orders behind the same past calls, and four behind none: what comes out is what each text says that is read whole."""
        kinds = ["linear_attention", "full_attention"]
        torch.manual_seed(1)
        tiny = AutoModelForCausalLM.from_config(Qwen3_5TextConfig(vocab_size=128, hidden_size=32, intermediate_size=64, num_hidden_layers=2, num_attention_heads=2,
            num_key_value_heads=1, head_dim=16, linear_num_key_heads=2, linear_num_value_heads=4, linear_key_head_dim=8, linear_value_head_dim=8, layer_types=kinds)).eval()
        by_letter = mock.Mock(side_effect=lambda text, **_: {"input_ids": torch.tensor([[ord(letter) for letter in text]])}, convert_tokens_to_ids=ord)
        four = ["Ship it tonight?", "No.", "Shall the violet kettle go out before the lamp does?", "Which of the two is it?"]
        past, other = f"{BEFORE}- Paint the gate? They took: Leave it.", f"{BEFORE}- Sell the kettle? They took: as proposed."

        def whole(text):
            said = tiny(input_ids=torch.tensor([[ord(letter) for letter in text]])).logits[0, -1].float().log_softmax(-1)
            return [said[ord(letter)].item() for letter in ascii_uppercase]

        reads = []
        tiny.register_forward_pre_hook(lambda *_: reads.append(1))
        # With their past calls, without any, and with another's behind one's: nothing of the first is left.
        for texts, count in (([past + NOW + one for one in four], 5), (four, 4), ([past + NOW + four[0], other + NOW + four[1], four[2], past + NOW + four[3]], 7)):
            reads.clear()
            with torch.inference_mode():
                said = model.chances(tiny, by_letter, texts)
            self.assertEqual((len(reads), [len(each) for each in said]), (count, [26] * 4))
            for text, letters in zip(texts, said):
                for one, same in zip(letters, whole(text), strict=True):
                    self.assertAlmostEqual(one, same, places=4)

    def test_the_likeliest_is_of_the_letters_it_may_choose(self):
        with mock.patch.object(model, "chances", lambda *_: [[-3.0, -1.0, -2.0] + [0.0] * 23] * 2):
            self.assertEqual(model.likeliest(None, Words(), [([{"content": "?"}], 3), ([{"content": "?"}], 1)]), [1, 0])

    def test_each_question_has_its_own_past_before_it_the_same_in_every_order(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "decisions.jsonl")
            made_up.write(path, count=60)
            questions, _ = read(path)
        asked, worked_out = [], mock.Mock(side_effect=beside)
        with mock.patch.object(model, "chances", lambda _, __, texts: asked.extend(texts) or [[0.0] * 26] * len(texts)), mock.patch.object(model, "beside", worked_out):
            model.answers(None, Words(), questions[-5:], "UTC", questions)
        texts = iter(asked)
        for question in questions[-5:]:
            before = beside(question, questions, "UTC")
            self.assertTrue(before)
            for order in orders(question):
                self.assertEqual(next(texts), before + messages(question.asked, "UTC", order)[-1]["content"])
        self.assertEqual((next(texts, None), worked_out.call_count), (None, 5))

    def test_where_an_option_stands_says_nothing(self):
        """One that leans to the first letter, whatever it is, and a little to what they would choose."""
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "decisions.jsonl")
            made_up.write(path, count=30)
            questions, _ = read(path)

        def leaning(_, tokenizer, texts):
            ways = [(question, order) for question in questions for order in orders(question)]
            self.assertEqual(len(texts), len(ways))
            return [[2.0 * (place == 0) + 0.5 * (place < len(order) and order[place] == question.call) for place in range(26)] for question, order in ways]

        with mock.patch.object(model, "chances", leaning):
            said = model.answers(None, Words(), questions, "UTC", [])
            self.assertEqual([option for option, _ in said], [question.call for question in questions])


    def test_a_way_of_their_own_is_learned_and_never_picked(self):
        """Somebody who always goes their own way with one kind of thing. What learns here only counts how often each option was right with each kind,
        from the rows that a model is trained on; it is asked as a model is."""
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "decisions.jsonl")
            made_up.write(path, count=400, elsewhere=True)
            older, newest = split(read(path)[0])
        laid = lambda prompt: [line[3:] for line in prompt.split("Options:\n")[1].splitlines()]
        kind = lambda prompt: prompt.splitlines()[0]
        counts = Counter()
        for row in rows(Words(), older, "UTC", shown=1):
            counts[kind(row["prompt"]), laid(row["prompt"])["ABCD".index(row["right"])]] += 1

        def counted(_, tokenizer, texts):
            return [[log(1 + counts[kind(text), option]) for option in laid(text)] + [-9.0] * (26 - len(laid(text))) for text in texts]

        with mock.patch.object(model, "chances", counted):
            shares, said = model.shares(None, Words(), newest, "UTC", []), model.answers(None, Words(), newest, "UTC", [])
        of = {is_own: [share[-1] for question, share in zip(newest, shares) if is_own_way(question) == is_own] for is_own in (True, False)}
        self.assertGreater(len(of[True]), 5)
        self.assertGreater(min(of[True]), 0.5)
        self.assertLess(max(of[False]), 0.5)
        for question, share, (option, sure) in zip(newest, shares, said):
            self.assertEqual(len(share), len(question.asked["options"]) + 1)
            self.assertLess(option, len(question.asked["options"]))
            self.assertEqual(sure, max(share[:-1]))
            self.assertAlmostEqual(sum(share), 1, places=4)


class WithoutTheNetwork(unittest.TestCase):
    def test_a_step_of_training_fetches_nothing_whatever_the_environment_says(self):
        """In a process and a cache of its own: what is fetched once would be found by the next."""
        step = """
import train, model, torch
from transformers import AutoModelForCausalLM
from transformers.models.qwen3_5.configuration_qwen3_5 import Qwen3_5TextConfig
kinds = ["linear_attention", "full_attention"]
tiny = Qwen3_5TextConfig(vocab_size=64, hidden_size=32, intermediate_size=64, num_hidden_layers=2, num_attention_heads=2, num_key_value_heads=1,
    head_dim=16, linear_num_key_heads=2, linear_num_value_heads=4, linear_key_head_dim=8, linear_value_head_dim=8, layer_types=kinds)
learning = AutoModelForCausalLM.from_config(tiny).to(model.device())
words = torch.randint(0, 64, (2, 70), device=model.device())
learning(input_ids=words, labels=words).loss.backward()
from transformers.integrations import hub_kernels
print("fetches" if hub_kernels._kernels_enabled() else "fetches nothing")
"""
        with tempfile.TemporaryDirectory() as cache:
            env = {**os.environ, "HF_HOME": cache, "HF_HUB_OFFLINE": "1", "USE_HUB_KERNELS": "YES"}
            told = subprocess.run([sys.executable, "-c", step], cwd=Path(__file__).parent, env=env, capture_output=True, text=True)
        self.assertEqual((told.returncode, told.stdout.strip()), (0, "fetches nothing"), told.stderr[-2000:])


@unittest.skipUnless(torch.backends.mps.is_available(), "a Mac's")
class OnAMac(unittest.TestCase):
    def test_a_frozen_layer_gives_the_same_answer_and_gradient(self):
        torch.manual_seed(1)
        weight = torch.randn(64, 96, device="mps", dtype=torch.bfloat16)
        results = []
        for product in (In32Bits.apply, torch.nn.functional.linear):
            x = torch.arange(2 * 5 * 96, device="mps").reshape(2, 5, 96).remainder(7).sub(3).to(torch.bfloat16).requires_grad_()
            y = product(x, weight)
            (y.float() ** 2).sum().backward()
            results.append((y.detach().float(), x.grad.float()))
        for ours, theirs in zip(*results):
            self.assertLess(((ours - theirs).norm() / theirs.norm()).item(), 0.01)

    def test_a_triangular_system_is_solved_with_its_gradient(self):
        torch.manual_seed(1)
        lower = (torch.randn(3, 4, 16, 16) * 0.1).tril(-1) + torch.eye(16)
        wanted = torch.randn(3, 4, 16, 8)
        a, b = lower.to("mps").requires_grad_(), (lower @ wanted).to("mps").requires_grad_()
        solved = torch.linalg.solve_triangular(a, b, upper=False, unitriangular=True)
        self.assertEqual(solved.device.type, "mps")
        self.assertLess((solved.detach().cpu() - wanted).abs().max().item(), 1e-4)
        solved.sum().backward()
        self.assertLess((b.grad.cpu() - torch.linalg.inv(lower).transpose(-1, -2) @ torch.ones(3, 4, 16, 8)).abs().max().item(), 1e-4)


if __name__ == "__main__":
    unittest.main()
