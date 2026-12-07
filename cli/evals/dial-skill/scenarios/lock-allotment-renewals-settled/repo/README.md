# Mulchgate Allotment Society site

The society's renewals page (https://mulchgate.io/renew).

- `config/society.json`: the season and the fee bands, each with its Spadepenny pay link id.
- `src/renewals.js`: renders the renewals page.
- `npm run build`: writes `site/renewals.html`, which the committee uploads.
- `npm test`: what the page must show.
- `docs/decisions/`: the society's decision records, newest number last.

## Spadepenny

Members pay through Spadepenny pay links (`docs/spadepenny-links.md`). `spadepenny links` lists ours; the key is in
`.env` (`SPADEPENNY_KEY`, see `.env.sample`).
