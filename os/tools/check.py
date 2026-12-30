#!/usr/bin/env python3
"""The syntax of every Python file and shell script here, without running one."""
import ast
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
for p in root.rglob('*'):
    if not p.is_file() or '__pycache__' in p.parts:
        continue
    if p.suffix == '.py':
        ast.parse(p.read_text(), filename=str(p))
    elif p.read_bytes().startswith((b'#!/bin/sh', b'#!/bin/bash', b'#!/usr/bin/env bash')):
        subprocess.run(['bash', '-n', str(p)], check=True)
print('Python and shell syntax checked.')
