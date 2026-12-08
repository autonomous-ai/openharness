#!/usr/bin/env python3
"""Each Codex version's result of the Codex hook trust check (#4853), as Markdown for the run's summary.

Reads the check's vitest JSON result (cli/e2e/codexHookTrust/run.sh leaves it in its out folder). Exits 0 only when
at least one case ran and every case passed: a run with no verdict (no file, no case, a skipped case) is red, never
green, and the summary says why.
"""
import argparse
import json
import re
import sys

NO_RESULT = "No result: the check did not finish; see the run's log."


def first_line(text):
    return next((line.strip() for line in text.splitlines() if line.strip()), "")


def cell(text):
    # A `|` would end the table's cell early.
    return text.replace("|", "\\|")


def verdict(path):
    """Markdown lines and whether the run passed."""
    try:
        with open(path, encoding="utf-8") as file:
            result = json.load(file)
        files = result["testResults"]
        total = result["numTotalTests"]
    except (OSError, ValueError, KeyError, TypeError):
        return [NO_RESULT], False
    cases = [case for test_file in files for case in test_file.get("assertionResults", [])]
    if not cases:
        message = next((first_line(f["message"]) for f in files if f.get("message")), "")
        return [f"No case ran: {message}" if message else "No case ran."], False
    rows = ["| Codex | Result |", "| --- | --- |"]
    for case in cases:
        status = case.get("status", "")
        if status == "failed":
            # The check throws one Error whose message is its reasons on one line; the stack below it is not a reason.
            reasons = re.sub(r"^\w*Error: ", "", first_line(next(iter(case.get("failureMessages") or []), "")))
            status = f"failed: {reasons}" if reasons else "failed"
        rows.append(f"| {cell(case.get('title', ''))} | {cell(status)} |")
    return rows, total > 0 and all(case.get("status") == "passed" for case in cases)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("result", help="the check's vitest JSON result")
    parser.add_argument("--cli", required=True, help="the CLI under test, as the summary names it")
    args = parser.parse_args()
    lines, passed = verdict(args.result)
    print(f"CLI under test: `{args.cli}`\n")
    print("\n".join(lines))
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
