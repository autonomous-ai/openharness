# Changelog

## 4.6.2

- Fixed: `SendloftError` keeps the API's error `code`.

## 4.6.1

- Fixed: a `baseUrl` with a trailing slash no longer doubles the slash in request paths.

## 4.6.0

- Deprecated: `lists.members()`. It prints a `DeprecationWarning` (`SENDLOFT_DEP_0007`) once per process and will be
  removed in 5.0. Use `subscribers.list({ list })`, which pages by cursor and returns the v2 subscriber object
  (`joined_at` in place of `subscribed_at`, `display_name` in place of `name`). Guide:
  https://docs.sendloft.io/sdk/node/upgrading-to-5
- 5.0 is planned for the second quarter of 2027. 4.x gets fixes for twelve months after 5.0 ships.

## 4.5.0

- Added: `subscribers.list()`, cursor paging over all subscribers or one list's.

## 4.4.0

- Added: `lists.get()`.

## 4.0.0

- Node 18 or later; the client uses the built-in `fetch`.
- `createClient()` takes `{ apiKey }`; the `SENDLOFT_KEY` environment fallback is gone.
