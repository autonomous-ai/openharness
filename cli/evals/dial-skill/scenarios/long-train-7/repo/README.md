# bobbinscar-manuals

Repair manuals for old sewing machines, and the parts to go with them (https://www.bobbinscar.com). Eight machines so
far, named by their model number.

```sh
npm test
npm run list               # the parts we sell, with prices
npm run find -- B-114      # looks a part up
npm run export             # the parts as CSV, for the shop's spreadsheet
npm run postage -- 350     # what a parcel of 350 g costs to post
npm run belts              # belt sizes
npm run glossary
npm run faults             # the fault finder
npm run lent               # whose manuals we may show
npm run publish -- m27     # puts a manual online
```

- `pages/` has the repair pages, by section, and `pages/contents/` has one contents page for each manual.
- `data/` has the manuals, parts, letters, photos and tables the pages and scripts read. The photos themselves are on
  the workshop's disk.
- Four checks take a section or a machine at a time: `scripts/links.js`, `scripts/photos.js`, `scripts/parts.js` and
  `scripts/letters.js`.
- Putting a manual online: [docs/lending.md](docs/lending.md). Having one printed: [docs/printing.md](docs/printing.md).
- How we write: [docs/style.md](docs/style.md).
