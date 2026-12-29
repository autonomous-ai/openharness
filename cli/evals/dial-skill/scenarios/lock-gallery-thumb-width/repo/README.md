# Gesso Yard gallery

The works page at https://gessoyard.io/works. `npm run build` writes it to `site/` from `works.json`; the host deploys
`site/` when `main` changes.

Images are not in this repo. Every original is uploaded to our Cropmarten account (`gessoyard`) and served from its CDN,
`img.cropmarten.dev`. How Cropmarten resizes on the fly is in `docs/cropmarten-resizing.md`. The `cropmarten` CLI reads
our API key, `CROPMARTEN_API_KEY`, from `.env`.

Things the group has settled, and things it has not yet, are in `docs/decisions.md`.
