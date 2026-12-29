# Tapesorrel

Recorded memories of one valley, from 1961 on: who spoke, where, on which tape, and what they said. This holds the
catalogue, the transcripts and the pages of https://www.tapesorrel.io.

```
npm test
npm run build                  # build/: the pages, from pages/, collections/ and data/
npm run find -- Moira          # looks through speakers and notes
npm run labels -- ferry        # labels for a collection's boxes
npm run captions -- ferry-01   # captions for a film, from a transcript
npm run loans                  # the recorders that are out
npm run price -- saltings      # what Scribewhin would charge to type up a collection
```

- `collections/`: one file a collection, one line a tape. The fields: [docs/cataloguing.md](docs/cataloguing.md).
- `transcripts/`: what was said, with times. How we write them: [docs/transcripts.md](docs/transcripts.md).
- `batches/`: tapes sent away to be typed up: [docs/batches.md](docs/batches.md).
- `pages/`: the site. `{{tapes}}` on a page becomes its collection's table.

The checks take one thing at a time: `scripts/check.js <collection>`, `scripts/links.js <page>` and `scripts/gaps.js
<transcript>`. What they find is nearly always a slip of the keys. Put it right where it stands.
