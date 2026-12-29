#!/usr/bin/env python3
"""Hold the vendored Seeed parts to the sha256 table in components/seeed/SEEED.md, both ways.

Prints one line per difference and exits 1, so an edit to a vendored file, a file added beside them or one removed
fails the Eye's tests: a change to the parts is a new pin, never an edit.
"""
import argparse
import hashlib
import re
import sys
from pathlib import Path

DEFAULT_ROOT = Path(__file__).resolve().parents[1] / 'components' / 'seeed'
ROW = re.compile(r'^\|\s*(\S+)\s*\|\s*([0-9a-f]{64})\s*\|\s*$')


def listed(root):
    rows = {}
    for line in (root / 'SEEED.md').read_text(encoding='utf-8').splitlines():
        match = ROW.match(line)
        if match:
            rows[match.group(1)] = match.group(2)
    return rows


def present(root):
    files = {}
    for path in sorted(p for p in root.rglob('*') if p.is_file()):
        rel = path.relative_to(root).as_posix()
        if rel != 'SEEED.md':
            files[rel] = hashlib.sha256(path.read_bytes()).hexdigest()
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--root', type=Path, default=DEFAULT_ROOT, help='the components/seeed folder')
    root = parser.parse_args().root
    rows, files = listed(root), present(root)
    problems = []
    for rel in sorted(rows.keys() | files.keys()):
        if rel not in files:
            problems.append('missing: %s' % rel)
        elif rel not in rows:
            problems.append('not in SEEED.md: %s' % rel)
        elif files[rel] != rows[rel]:
            problems.append('changed: %s' % rel)
    for line in problems:
        print(line)
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
