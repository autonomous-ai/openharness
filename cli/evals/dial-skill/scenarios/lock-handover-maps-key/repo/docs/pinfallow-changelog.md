# Pinfallow JS changelog

Kept from https://docs.pinfallow.dev/js/changelog, newest first, the versions since the one we run.

## 3.4.1 (19 November 2026)

- Fixed: clustered markers jumped on touch zoom in mobile browsers.
- Fixed: `fitTo` ignored `padding` on maps narrower than 400 px.

## 3.4.0 (5 November 2026)

- New style `outdoors-v6`: the `outdoors-v5` look, plus public footpaths and stiles from the national rights-of-way data.
- `outdoors-v5` is retiring: maps that ask for it get a console warning now, and a plain street map from 31 March 2027.
  Change `pinfallow://styles/outdoors-v5` to `pinfallow://styles/outdoors-v6`; nothing else changes.
- The loader and stylesheet keep their names: `https://cdn.pinfallow.dev/js/<version>/pinfallow.min.js` and
  `pinfallow.css` beside it.

## 3.3.0 (8 October 2026)

- `Map#addLine` takes `dash` for dashed routes.
- No breaking changes.
