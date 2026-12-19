# Pedalknowe

Cycling lessons for children, in a barn, a school yard, a park and round an old quarry (https://www.pedalknowe.com). This
holds what runs, who is booked, our pages and our letters.

```
npm test
npm run build                  # build/: the pages, from pages/ and data/
npm run lessons                # what runs, when it ends and who teaches it
npm run waiting -- barn-sat-1  # who is waiting for a place
npm run register -- yard-tue   # the sheet an instructor takes along
npm run confirm -- S-101       # the message a family gets for a booking
npm run price -- beginner 2    # a course for two children of one family
npm run kit                    # the bikes by size
npm run letter -- <opening>    # lays out the winter letter, see docs/letters.md
```

- `data/`: lessons, bookings, instructors, bikes, prices. Levels and house rules: [docs/lessons.md](docs/lessons.md).
- `inbox/`: bookings as they come in, one file for each way in. `node scripts/pull.js <site|phone|school|shop>` takes
  the new ones into `data/bookings.json` and names any it can't.
- `node scripts/clashes.js <instructor>` looks for lessons of one person that overlap.
- `node scripts/words.js <page>` counts a page's words: 150 is the most a parent reads on a phone.

What the first two find is a typing slip nine times out of ten. Put it right in the file it is in and run them again.
