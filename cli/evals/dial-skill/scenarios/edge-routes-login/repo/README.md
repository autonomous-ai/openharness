# gorsemantle-edge

The redirects in front of www.gorsemantle.com. Edgebarrow serves them at the edge, before a request reaches the shop.

## Layout

- `edgebarrow.json`: the Edgebarrow project and zone, and where its redirects start.
- `edge/rules.json`: the list of rule files, tried in that order. The first rule that matches wins.
- `edge/rules/*.json`: one file per area of the site (blog, shop, help…).
- `src/redirects.js`: Edgebarrow's matching, so `npm test` shows where each old link lands before we deploy.
- `test/`: the links we care about, by area.
- `vendor/edgebarrow/`: Edgebarrow's CLI changelog, kept here as of the CLI we use.

## Working on redirects

```sh
npm test            # every redirect resolves as the tests say
npm run deploy      # edgebarrow deploy, to the www.gorsemantle.com zone
```

See [docs/edgebarrow-redirects.md](docs/edgebarrow-redirects.md) for adding a redirect and for deploying.

Owner: web team (Ines Albrecht). Status of the edge: https://status.edgebarrow.dev
