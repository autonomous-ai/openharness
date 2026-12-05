# Changelog

What changed in each release of the routes API. Newest first; versions follow semver. New entries go under
"Unreleased" as they merge.

## Unreleased

### Added

- `GET /v1/routes/{routeId}/stops`: a route's stops in driving order, with each stop's time window, status and eta,
  filtered by `status` if asked (#58).

### Changed

- Errors from the API carry a stable `code` beside the `message` (#55).

### Fixed

- `GET /v1/routes/{routeId}` answers 404 `route_not_found` rather than 500 for an id that is no route (#61).
- `GET /v1/routes` refuses a `date` that is not YYYY-MM-DD with 400 `bad_date`, rather than listing nothing (#63).

## 3.1.4 (2026-11-20)

### Fixed

- `stopCount` counted the stops of every route on the day, not the route's own (#52).

## 3.1.3 (2026-11-06)

### Changed

- Failures sent to Stackmorrow carry the request's method and path as tags (#49).

## 3.1.2 (2026-10-23)

### Fixed

- `GET /v1/routes?depotId=` with an unknown depot answers an empty list, not 500 (#46).

## 3.1.0 (2026-10-09)

### Added

- `GET /v1/routes` takes `depotId` (#41).

## 3.0.0 (2026-09-18)

### Changed

- Every path is under `/v1`. The unversioned paths were removed (#33).
