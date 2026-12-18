# dunlinmere-print-and-post

The words that go out with a Dunlinmere walking pole: the help pages, the emails after an order, the packing slip and the
returns label.

```sh
npm test
```

- `help/` is the help pages, hosted by Tansyburrel. `help/site.json` holds their address, and the tests check that every
  link to them uses it. `tansyburrel site publish` puts an edit live (`tansyburrel --help` for the rest; the key is in
  `.env`).
- `emails/`, `print/` and `site/` are what links to them.
- `data/company.json` is our own address. `src/returns.js` writes the returns label from it.

## Domains

dunlinmere.io and its DNS are at our registrar, where Corin has the only sign-in. It asks for a code from his phone.
