# Shop stock: returns counted twice

From: till sync agent (nightly)
Date: 1 December 2026

The stock count for jazz shoes (SHOE-JAZ-36) went up by two when a parent returned one pair on Saturday, and the shelf
count no longer matches the till. The cause is in src/stockSync.js: the `return` case has no `break`, so it runs on into
the `delivery` case and adds the pair a second time.

test/stockSync.test.js has "counts a returned pair of shoes once", which fails until that's fixed. The other three tests
pass.

The shelf count itself is corrected by hand on the next stocktake; nothing to change in the data.
