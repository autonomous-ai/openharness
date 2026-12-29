#!/usr/bin/env python3
"""Refresh cli/ci-e2e-durations.json, the per-file times the CLI's end-to-end shards are planned by.

Give it passing "CLI end to end" runs, each with its cli-e2e-summary.json (`gh run download RUN --name
cli-e2e-summary --dir DIR`). Each file's hint is its longest time over the runs, rounded up to 100 ms: a shard planned
by the slow run's times still fits on a fast runner. Files under a second are left out, as in cli/ci-test-durations.json,
and cost the default. Two or more runs from different runners is a good sample; runner speed varies.

    python3 scripts/cli-e2e-durations.py 46958371109=DIR1/cli-e2e-summary.json 47017827062=DIR2/cli-e2e-summary.json
"""
import argparse
import json
from pathlib import Path
import re
import sys

OUTPUT = Path(__file__).resolve().parents[1] / "cli/ci-e2e-durations.json"
RUNS = "https://github.com/autonomous-ai/openharness/actions/runs/"
# The paths cli/src/__fixtures__/ciTestSequencer.ts accepts as end-to-end hints (E2E_HINT_PATH), without a `..`.
E2E_FILE = re.compile(r"e2e/(?:[^/\\]+/)*[^/\\]+\.e2e\.ts")
MIN_MS = 1000


def durations_document(summaries, current):
    """The hints file for {run id: summary}, keeping [current]'s schema, default and description."""
    longest = {}
    for run, summary in summaries.items():
        if summary.get("suite") != "e2e" or summary.get("status") != "passed":
            raise ValueError(f"run {run}: not a passing end-to-end summary")
        durations = summary.get("durations_ms")
        if not isinstance(durations, dict) or not durations:
            raise ValueError(f"run {run}: no durations_ms")
        for path, ms in durations.items():
            if not E2E_FILE.fullmatch(path) or ".." in path.split("/") or type(ms) is not int or ms <= 0:
                raise ValueError(f"run {run}: invalid duration for {path!r}")
            longest[path] = max(longest.get(path, 0), ms)
    return {"schema": current["schema"], "sourceRuns": [RUNS + run for run in summaries],
            "description": current["description"], "defaultDurationMs": current["defaultDurationMs"],
            "durationMs": {path: -(-ms // 100) * 100 for path, ms in sorted(longest.items()) if ms >= MIN_MS}}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("summaries", nargs="+", metavar="RUN=SUMMARY",
                        help="a passing run's id and its cli-e2e-summary.json")
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    summaries = {}
    for item in args.summaries:
        run, _, path = item.partition("=")
        if not run.isdigit() or not path:
            parser.error(f"give each summary as RUN=SUMMARY, not {item!r}")
        summaries[run] = json.loads(Path(path).read_text())
    document = durations_document(summaries, json.loads(args.output.read_text()))
    args.output.write_text(json.dumps(document, indent=2) + "\n")
    hints = document["durationMs"]
    print(f"{len(hints)} files, {sum(hints.values()) / 60000:.0f} min in all, from {len(summaries)} runs: {args.output}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError) as error:
        print(f"CLI e2e durations error: {error}", file=sys.stderr)
        sys.exit(1)
