# Supplier feed: three rows skipped

From: catalogue import agent (nightly run)
Date: 2 December 2026

Last night's `npm run import:skus` read 5 of the 8 rows in data/supplier-feed.csv and skipped these:

- WS-4P-NAT, Wool & Silk 4ply, Natural
- WS-4P-SLT, Wool & Silk 4ply, Slate
- THR-CTN-SET, Cotton & linen thread set

All three have an ampersand in the name. The name check in src/importSkus.js (`PRINTABLE_NAME`) keeps out characters
the shelf-label printer can't print, and `&` isn't on its list. Owen printed a label with an ampersand on the shop's
printer on Tuesday and it came out fine, so `&` can go on the list.

I added a test that fails until then: "keeps a product whose name has an ampersand" in test/importSkus.test.js.
