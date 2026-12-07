# Contourling changelog

Vendored from https://contourling.dev/changelog on 2026-11-20; newest first.

## 2026-11-03: map styles v3

- Map styles move to one URL scheme: `https://tiles.contourling.dev/styles/v3/<style>/style.json`.
- The v2 styles map to v3 as follows:

  | v2 URL | v3 URL |
  |---|---|
  | `https://tiles.contourling.dev/styles/outdoor-v2/style.json` | `https://tiles.contourling.dev/styles/v3/outdoor/style.json` |
  | `https://tiles.contourling.dev/styles/light-v2/style.json` | `https://tiles.contourling.dev/styles/v3/light/style.json` |
  | `https://tiles.contourling.dev/styles/satellite-v2/style.json` | `https://tiles.contourling.dev/styles/v3/satellite/style.json` |

- v2 style URLs are deprecated and will be retired; once retired they answer `410 Gone`.
- Keys are unchanged: the same `?key=` works for v2 and v3.
- `contourling styles` lists the styles your key may use.

## 2026-08-14: planner exports

- Contourling Planner exports a planned walk as a GPX route (`<rte>` with `<rtept>` points, each with `<ele>`), not a
  track. Elevations come from our terrain model, to the nearest metre.

## 2026-05-02: contour labels

- Contour labels in the outdoor style are drawn every 50 m above 300 m, and every 25 m below.
