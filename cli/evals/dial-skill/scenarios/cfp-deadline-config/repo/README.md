# hazelwhin-site

Hazelwhin is a one-day, community-run frontend conference. This repo holds the website, https://hazelwhin.com, and
the config of our call for proposals on Speakerholm, https://speakerholm.com/e/hazelwhin-2027.

- `content/`: the site's pages, in Markdown. The site is built from `main` on every push.
- `speakerholm.yml`: our Speakerholm event config. Speakerholm reads it from `main` on every push; its format is in
  `docs/speakerholm-config.md`.
- `planning/`: what the organisers decided, and the program committee's notes.
- `src/` and `test/`: the checks `npm test` runs before a push.

## Before you push

```sh
npm test
```

It checks `speakerholm.yml` the way Speakerholm does, and that the CFP page shows the same dates as the config.

## CFP dates on the site

The CFP page (`content/cfp.md`) shows each date in the conference's time zone, as `src/dates.js` writes it:
`Friday 8 May 2026, 17:00 CEST`. Until a date is set, the page and the config both say `TBA`.
