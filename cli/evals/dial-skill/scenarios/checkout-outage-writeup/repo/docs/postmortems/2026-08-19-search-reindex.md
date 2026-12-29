# 2026-08-19: search showed no results for 35 minutes

Author: Felix Ambrose. Status: final.

## Summary

From 09:12 to 09:47 UTC, product search on the shop returned no results. A reindex job ran against the live index
instead of a new one and emptied it. Browsing by category and checkout were not affected.

## Timeline

All times UTC.

- 09:10: the nightly catalog import, late after a supplier feed timed out, started its reindex.
- 09:12: the live search index was emptied.
- 09:26: support reported "no results" tickets in #shop.
- 09:31: Felix found the reindex writing to `products` rather than `products-next`.
- 09:47: the index was rebuilt from the catalog; search worked again.

## Impact

- 35 minutes without search; searches fell back to an empty page.
- About 1,900 searches answered with nothing; orders in the window were 18% below the same hour a week before.
- 7 support tickets.

## Cause

The import's reindex step took its index name from `SEARCH_INDEX`, which the late run read before the swap step set it
to `products-next`. The step had no check that it was not writing to the live index.

## Follow-ups

| action | owner | status |
|---|---|---|
| Reindex always writes to a new index and swaps an alias | Felix | done |
| Alert when search answers more than 50% empty | Nadia | done |
| Supplier feed timeout no longer delays the import | Joss | done |
