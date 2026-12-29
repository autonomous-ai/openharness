# quiet-furrow-help

The help centre of [Quiet Furrow](https://quietfurrow.dev), farm records for small farms: fields, sprays, livestock,
invoices. Hosted on Pagerook at https://help.quietfurrow.dev.

## Working on articles

```sh
npm run check    # front matter, slugs, categories, links and images
npm test         # the checker's own tests
```

No dependencies: Node 22 or later. How we write articles, and what the checker looks for: `docs/writing.md`.

## Layout

- `articles/<category>/<slug>.md`: one article each
- `images.json`: the images articles show, as uploaded to Pagerook's media library
- `pagerook.yml`: the site's settings on Pagerook: theme, categories, redirects
- `scripts/`: the checker
- `docs/`: our writing guide and our copy of Pagerook's docs (`docs/pagerook-*.md`)

## Publishing

Every merge to main is published by CI with the site's deploy token. Pagerook's dashboard:
https://app.pagerook.dev/sites/quiet-furrow-help · Docs: https://docs.pagerook.dev · Status: https://status.pagerook.dev

The theme moves from `harvest@4.6` to `harvest@5` once the articles are clean; its changelog is
`docs/pagerook-changelog.md`.
