# halidecove.io

The Halide Cove studio site: a gallery page per shoot, built from `content/shoots.json` and the web images in
`public/images/`.

```sh
npm run build   # the site into dist/
npm test
```

`dist/` is what the host serves; `public/_redirects` is read by the host as it is. The originals are not in this repo:
they live on the studio NAS and in our Filmhassock archive (`archive/originals.json`, `docs/filmhassock-cli.md`).
Settings are in `.env` (see `.env.sample`).
