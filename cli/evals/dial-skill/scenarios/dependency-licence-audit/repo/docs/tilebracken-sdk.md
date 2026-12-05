# Tilebracken Maps SDK for the web

Copied from https://docs.tilebracken.com/web/sdk on 2026-06-02 (SDK 4.x).

## Quick start

```js
import { createMap } from '@tilebracken/maps'

const map = createMap(document.getElementById('map'), {
  key: 'tbk_pub_…',
  style: 'outdoors-v3',
  center: [10.75, 59.91],
  zoom: 11,
})
```

## Keys

Tilebracken has two kinds of key:

- **Public keys** (`tbk_pub_`) draw maps in a browser. They ship in your page, so restrict each one to your own
  origins in the console: https://console.tilebracken.com/keys.
- **Secret keys** (`tbk_sec_`) call the tile upload and account APIs from a server. Never put one in a page.

## Styles

`outdoors-v3` (contours, trails, huts), `streets-v5`, `satellite-v2` and `winter-v1`. Each style's tiles count against
your plan's monthly map loads, shown in the console.

## Offline tiles

`map.offline.saveRegion(bounds, { minZoom, maxZoom })` stores a region's tiles in the browser. Saved tiles count once,
when they are saved.

## Licensing

The SDK and its styles come under the Tilebracken Community Licence, in `LICENSE` of the package. Plans and prices are
on https://tilebracken.com/pricing; questions to https://tilebracken.com/contact.

## Changelog

The SDK's changelog ships in the package as `CHANGELOG.md`.
