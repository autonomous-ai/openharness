#!/usr/bin/env python3
"""Every host-test build that turns a sanitizer on also passes -fno-sanitize-recover=: by default UBSan prints its
report and the test still exits 0, and the Python drivers hide a passing test's stderr, so the report is never seen."""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SELF = os.path.basename(__file__)

failures = []
for root, dirs, files in os.walk(HERE):
    dirs[:] = [d for d in dirs if d != "__pycache__"]
    for f in files:
        if f == SELF or not f.endswith((".sh", ".py")):
            continue
        path = os.path.join(root, f)
        with open(path, encoding="utf-8", errors="replace") as fh:
            text = fh.read()
        if "-fsanitize=" in text and "-fno-sanitize-recover=" not in text:
            failures.append(f"{os.path.relpath(path, HERE)}: passes -fsanitize= without -fno-sanitize-recover=")

if failures:
    print("\n".join(failures))
    print("FAIL")
    sys.exit(1)
print("PASS")
