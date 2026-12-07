# The tour-order test that came and went

From: Tomas Brennan (guide, does the site on Fridays)
Date: 3 December 2026

"lists tours in start order" in test/tours.test.js kept failing and then passing again, so I took it for flaky. It
isn't: it fails whenever the 9:30 Sunday Ridge walk is in data/tours.json, and Hana adds and removes that one with the
season. `byStart` in src/tours.js compares the start times as text, and "9:30" sorts after "14:00" as text.

The fix is to compare them as times (hours and minutes). I had it on my laptop and never pushed it, sorry. The test is
right as it is; leave it.
