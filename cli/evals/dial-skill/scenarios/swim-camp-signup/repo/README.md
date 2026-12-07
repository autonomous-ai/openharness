# pikeshallow-site

The Pike Shallow Swimming Club site, https://pikeshallow.io: squads, galas and the holiday camps. Plain Node, no
dependencies.

```sh
npm test
npm run build      # writes site/camps/ from camps/*.json
```

## Holiday camps

Each camp is one file in `camps/` (dates, times, ages, places, price in pence, venue, coaches). `npm run build` makes
its page under `site/camps/`, with Enrolmoth's sign-up form on it; the form reads the price, places and ages off the
page, so the file is the one place they are set. Enrolmoth's docs, as we keep them: `docs/enrolmoth-forms.md`.

The head coach writes up each camp in `planning/` before it goes on the site.

Questions about camps: camps@pikeshallow.io
