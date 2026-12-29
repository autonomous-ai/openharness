#!/usr/bin/env python3
"""check_seeed.py holds the vendored Seeed parts to SEEED.md (run: python3 -I test/test_check_seeed.py)."""
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

FW = Path(__file__).resolve().parents[1]
CHECK = FW / 'scripts' / 'check_seeed.py'
SEEED = FW / 'components' / 'seeed'
SOURCE = 'sscma_client/src/sscma_client_ops.c'


def check(root=None):
    args = [sys.executable, '-I', str(CHECK)] + (['--root', str(root)] if root else [])
    return subprocess.run(args, capture_output=True, text=True)


class CheckSeeed(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / 'seeed'
        shutil.copytree(SEEED, self.root)

    def assertFails(self, needle):
        run = check(self.root)
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn(needle, run.stdout)

    def test_tree_passes(self):
        run = check()
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(run.stdout, '')

    def test_copy_passes(self):
        run = check(self.root)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)

    def test_flipped_byte_fails(self):
        path = self.root / SOURCE
        data = bytearray(path.read_bytes())
        data[len(data) // 2] ^= 0x01
        path.write_bytes(bytes(data))
        self.assertFails(SOURCE)

    def test_extra_file_fails(self):
        (self.root / 'sscma_client' / 'extra.c').write_bytes(b'int x;\n')
        self.assertFails('sscma_client/extra.c')

    def test_deleted_file_fails(self):
        (self.root / SOURCE).unlink()
        self.assertFails(SOURCE)

    def test_row_without_file_fails(self):
        md = self.root / 'SEEED.md'
        row = '| sscma_client/src/ghost.c | %s |\n' % ('0' * 64)
        md.write_text(md.read_text(encoding='utf-8') + row, encoding='utf-8')
        self.assertFails('sscma_client/src/ghost.c')


if __name__ == '__main__':
    unittest.main()
