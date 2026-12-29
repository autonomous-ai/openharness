# gpxweave changelog

## 3.1.0 (2026-10-22)

- `writeGpx` keeps `<extensions>` it read.
- Tracks with more than 100,000 points parse in a stream.

## 3.0.0 (2026-06-30)

- Breaking: `parseGpx` returns `{ tracks, routes, waypoints }`; times are `Date` objects, no longer strings.
- Breaking: drops its own copy of datepetal 1.x; times come from the platform's `Date`.
- Node 20 or later.

## 2.3.0 (2025-12-01)

- `parseGpx` reads elevation (`<ele>`) on route points.

## 2.2.0 (2025-08-14)

- `writeGpx` writes route points.
