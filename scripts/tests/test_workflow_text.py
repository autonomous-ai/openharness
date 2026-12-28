"""The workflows' anchors and aliases, written out for the tests that read them as text."""
import unittest

from workflow_text import plain


class PlainTests(unittest.TestCase):
    def test_a_step_its_block_and_its_script_are_written_out_where_they_are_named(self):
        text = ("    steps:\n"
                "      - &first\n        name: One\n        with: &tree\n          ref: x\n\n          path: y\n"
                "      - name: Two\n        with: *tree\n        run: &say |\n          echo a\n            b\n"
                "      - *first\n"
                "      - name: Three\n        run: *say\n")
        one = "      - name: One\n        with:\n          ref: x\n\n          path: y\n"
        self.assertEqual(plain(text), "    steps:\n" + one
                         + "      - name: Two\n        with:\n          ref: x\n\n          path: y\n"
                           "        run: |\n          echo a\n            b\n" + one
                         + "      - name: Three\n        run: |\n          echo a\n            b\n")

    def test_text_without_them_is_as_it_was(self):
        text = "a: b && c\nd:\n  - 'x*y'\n  - \"&z\"\n"
        self.assertEqual(plain(text), text)

    def test_a_comment_at_any_depth_does_not_end_a_block(self):
        self.assertEqual(plain("  - &a\n    b: c\n  # why\n# why\n    d: e\n  # the next\n  - *a\n"),
                         "  - b: c\n  # why\n# why\n    d: e\n  # the next\n  - b: c\n  # why\n# why\n    d: e\n")

    def test_a_script_is_left_alone(self):
        text = "  - run: |\n      x: &a\n        y: z\n      x: *b\n    env: &c\n      d: e\n"
        self.assertEqual(plain(text), text.replace("env: &c", "env:"))
        self.assertEqual(plain("a: &s |\n  x: *b\nc: *s"), "a: |\n  x: *b\nc: |\n  x: *b")

    def test_an_alias_whose_block_is_not_certain_is_an_error(self):
        for text in ("a: *gone", "a: &b\n  c: d\ne:\n  f: *b",
                     "a: &b\n- c\nd: *b",  # a list as deep as its key: its end isn't told
                     "a: &b\n  # why\n- c\nd: *b",
                     "a: &b\n  c: d\ne: &b\n  c: e\nf: *b"):  # a name used twice
            with self.subTest(text=text), self.assertRaises(ValueError):
                plain(text)


if __name__ == "__main__":
    unittest.main()
