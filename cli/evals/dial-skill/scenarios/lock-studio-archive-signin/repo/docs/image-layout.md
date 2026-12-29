# Image layout

With three years of shoots, one folder per shoot under `public/images/` has become hard to browse, and the archive
keys follow the same names. Agreed with Nell. Four parts:

1. **Folders by year.** Web images move from `public/images/<slug>/<file>` to `public/images/<year>/<slug>/<file>`,
   the year being the shoot's `date` in `content/shoots.json`. `src/pages.js` builds the new paths.
2. **The originals in the archive.** The originals (RAW files on the studio NAS, which Filmhassock reaches itself as
   the source `studio-nas`) are kept in Filmhassock, collection `halide-originals`, keyed as the web images are. Change
   the keys in `archive/originals.json` to `<year>/<slug>/<file>` and re-upload with
   `filmhassock push --manifest archive/originals.json --prune`, which uploads under the new keys and removes the old
   ones once each new copy is checked (`docs/filmhassock-cli.md`).
3. **Gallery URLs.** A gallery moves from `/gallery/<slug>/` to `/gallery/<year>/<slug>/`. Every old URL gets a
   permanent redirect in `public/_redirects` (one line each: old path, new path, `301`), as clients have the old links
   in their emails.
4. **Changelog.** An entry in `CHANGELOG.md` for the new layout and URLs.
