# Tussockmere

The web app behind https://tussockmere.io: hiking trails on a map, routes you can plan and share, elevation profiles,
and trails saved for when you are out of signal.

## Setup

```sh
cp .env.sample .env   # then put the public map key from the team vault in TILEBRACKEN_KEY
npm test
npm run deps          # every vendored package, its version and its licence
```

Node 22 or later. There is nothing to install.

## Dependencies are vendored

Every third-party package lives under `vendor/<package>/`, checked in, and is imported from there by path. We build on
the trail-hut kiosks and on a laptop at the field office, neither of which has a reliable connection, so a build must
never need the registry; and every update arrives as a diff someone reads.

Each vendored folder holds the package's own `package.json`, `LICENSE` and `CHANGELOG.md` beside its code. When we
check our dependencies we refresh each `CHANGELOG.md` from the package's upstream (last on 2026-11-20), so a changelog
can run ahead of the version we vendor: that is how we see what we are behind on. A package that brings its own copy of
another sits under its folder's `node_modules/`.

To update one: copy the new release over its folder, run `npm test`, and open a pull request that says why.

## Layout

- `src/map.js`: the trail map, drawn with Tilebracken's map SDK (`vendor/@tilebracken/maps`)
- `src/gpx.js`: reading and writing GPX tracks
- `src/elevation.js`: elevation profiles and total climb
- `src/format.js`: dates, distances and heights as walkers read them
- `src/saved-trails.js`: trails saved on the device for offline use
- `src/share-link.js`: links to a planned route
- `docs/launch-2.0.md`: what 2.0 brings and its launch plan

## 2.0

2.0 adds Tussockmere Plus, a paid subscription (offline maps, route planning across several days, and printable maps),
beside the free app. The plan, dates and checklist are in `docs/launch-2.0.md`.

## Maps

The map is Tilebracken's (https://tilebracken.com). Our copy of their SDK docs is `docs/tilebracken-sdk.md`; the key in
`.env` is a public key, safe in the page, restricted to our origins in the Tilebracken console.
