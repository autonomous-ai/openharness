# 0006: Fees live in config

Status: accepted

Decided by the committee.

## Decision

`config/society.json` is the one record of the fee bands and amounts. The treasurer updates it after each AGM vote,
with the vote it follows in `fees_agreed`; the site and the pay links read it from there.
