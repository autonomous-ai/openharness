# rowingstaithe-site

The website of Rowing Staithe, our rowing club (https://www.rowingstaithe.io): pages, the outings calendar and the
banner across the top of every page. The site runs on Sitehoppet; banners are written in `content/banners/` and
published from there.

```sh
npm test
npm run banner -- flood-closure    # writes build/banner-flood-closure.html, a preview
```

`sitehoppet` is Sitehoppet's CLI. It signs in with `SITEHOPPET_TOKEN` from `.env` (copy `.env.sample`).

Who does what on the site, and how a banner goes up: [docs/site-notes.md](docs/site-notes.md). Our copy of Sitehoppet's
CLI reference: [docs/sitehoppet-cli.md](docs/sitehoppet-cli.md).

Questions: web@rowingstaithe.io
