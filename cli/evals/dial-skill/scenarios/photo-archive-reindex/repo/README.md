# Sepiacombe photo archive

The Sepiacombe History Society's photo catalogue, and the tools behind our public gallery at
https://photos.sepiacombe.dev, which Framecairn hosts.

- `catalogue.csv` holds one row per photo. The Tuesday volunteers add rows as they catalogue the donated boxes,
  following docs/cataloguing.md.
- `src/dates.js` reads a catalogue date, `src/timeline.js` puts the photos on the gallery's timeline by decade, and
  `npm run timeline` prints it.
- The gallery's search index is built at Framecairn from the scans on archive-mac. A full reindex takes a few hours.
- `npm test` runs the tests.

The `framecairn` CLI on this Mac is signed in as Ros, who holds the society's Framecairn account, with her token from
`.env`: whatever it changes is changed in her name, the plan and its billing included.
