"""What the model is taught is what the person said, and a Mac's shortcuts change nothing but the time."""

import tempfile
import unittest
from pathlib import Path

import torch

import made_up
from dataset import read, split
from model import In32Bits
from train import METHODS, SHOWN, is_right, rows


class Words:
    """A tokenizer that shows the prompt as it is."""

    eos_token = "<end>"

    def apply_chat_template(self, messages, **_):
        return messages[-1]["content"]


class WhatIsTaught(unittest.TestCase):
    def setUp(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "decisions.jsonl")
            made_up.write(path, count=100)
            self.train, _ = split(read(path)[0])
        self.rows = rows(Words(), self.train, "UTC")

    def option(self, row, letter):
        [line] = [line for line in row["prompt"].splitlines() if line.startswith(f"{letter}. ")]
        return line[3:]

    def test_the_letter_is_the_option_the_person_chose_however_they_are_laid_out(self):
        self.assertEqual(len(self.rows), SHOWN * len(self.train))
        for row, question in zip(self.rows, self.train * SHOWN):
            self.assertEqual(self.option(row, row["right"]), question.asked["options"][question.call])
            self.assertNotEqual(self.option(row, row["wrong"]), question.asked["options"][question.call])
        for place, question in enumerate(self.train):
            ways = {row["prompt"] for row in self.rows[place :: len(self.train)]}
            self.assertEqual(len(ways), min(SHOWN, len(question.asked["options"])))

    def test_each_method_reads_the_right_letter(self):
        row = {"prompt": "?", "right": "B", "wrong": "A"}
        self.assertEqual(METHODS["sft"][1](row, "<end>"), {"prompt": "?", "completion": "B<end>"})
        self.assertEqual(METHODS["dpo"][1](row, "<end>"), {"prompt": "?", "chosen": "B<end>", "rejected": "A<end>"})
        self.assertEqual(is_right(["B", " B", "A", "", "Because"], ["B", "B", "B", "B", "A"]), [1, 1, 0, 0, 0])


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
