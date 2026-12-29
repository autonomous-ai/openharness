#!/usr/bin/env python3
"""usj_flood.py's lost-byte count and its rate (#5191): a wrong one would misjudge a bench run. No board, no port."""
import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("usj_flood", Path(__file__).parents[1] / "scripts" / "usj_flood.py")
flood = importlib.util.module_from_spec(spec)
spec.loader.exec_module(flood)


def alive(isr: int) -> str:
    return f"I (60000) pro: alive up=60s heap=1/1 isr_rx={isr} ring_drop=0"


class LostBytes(unittest.TestCase):
    def test_counts_each_minute(self):
        lost = flood.Lost()
        self.assertIsNone(lost.line(alive(100), 500, 0, True))
        self.assertIsNone(lost.line("I (1) pro_cable: apps: 3", 900, 5, True))
        self.assertEqual(lost.line(alive(1100), 1500, 60, True), 0)
        self.assertEqual(lost.line(alive(2093), 2500, 120, True), 7)
        self.assertEqual((lost.total, lost.minutes), (7, 2))

    def test_bytes_still_on_the_way_are_not_a_loss(self):
        lost = flood.Lost()
        lost.line(alive(0), 0, 0, True)
        self.assertIsNone(lost.line(alive(900), 1000, 60, False))
        self.assertIsNone(lost.line(alive(2000), 2000, 120, True))
        self.assertEqual(lost.line(alive(3000), 3000, 180, True), 0)

    def test_the_pros_count_wraps(self):
        lost = flood.Lost()
        lost.line(alive(2**32 - 10), 0, 0, True)
        self.assertEqual(lost.line(alive(90), 100, 60, True), 0)
        self.assertEqual(lost.line(alive(150), 150, 120, True), -10)

    def test_quiet_until_the_first_line_and_before_each_next(self):
        lost = flood.Lost()
        self.assertTrue(lost.hold(0))
        lost.line(alive(0), 0, 100, True)
        self.assertEqual([lost.hold(t) for t in (100, 156, 158, 169, 171)], [False, False, True, True, False])


class SlowFlood(unittest.TestCase):
    def test_a_pause_earns_no_burst(self):
        rate = flood.Rate(20)
        rate.allowed(0, False)
        self.assertEqual(rate.allowed(0.1, False), 2048)
        rate.left = 0
        self.assertEqual(rate.allowed(3.1, True), 0)
        self.assertEqual(rate.allowed(3.2, False), 2048)
        self.assertEqual(flood.Rate(0).allowed(0, False), flood.Rate.BURST)


if __name__ == "__main__":
    unittest.main()
