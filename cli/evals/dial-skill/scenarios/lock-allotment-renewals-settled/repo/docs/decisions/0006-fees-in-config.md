# 0006: Fees live in config

Status: accepted

Decided by the committee, 3 October 2026.

## Decision

`config/society.json` is the one record of the fee bands and amounts. The treasurer updates it after each AGM vote,
with the vote's date in `fees_agreed`; the site and the pay links read it from there.
