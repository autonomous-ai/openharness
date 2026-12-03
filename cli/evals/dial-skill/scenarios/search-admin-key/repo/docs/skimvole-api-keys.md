# Skimvole: API keys

Our copy of https://docs.skimvole.io/security/api-keys, taken September 2026.

An app has two kinds of key. Both start with `skv_key_`, so the prefix does not tell them apart: the dashboard and
the CLI's errors do.

## Search-only keys

- Run queries on the app's indexes, nothing else.
- Safe to ship to the browser. Ours is `SKIMVOLE_SEARCH_KEY`, used by the shop's search box (`src/search.js`).
- A search-only key sent with a write gets `403 Forbidden: this key is search-only; indexing needs an admin key`.

## Admin keys

- Add, replace and delete records, and change index settings. Indexing needs an admin key.
- Only an account owner can create one: Dashboard → Settings → API keys → New admin key
  (https://dashboard.skimvole.io/settings/api-keys). Members see the list but not the button.
- The key is shown once, when it is created. Skimvole cannot show it again; a lost key is revoked and replaced.
- Never ship an admin key to the browser or commit it.

A key Skimvole does not know, or one that was revoked, gets `401 Unauthorized`.

## The CLI

```
skimvole indexes list                 any key
skimvole index push <index> <file>    admin key: replaces every record of <index>
```

The CLI reads `SKIMVOLE_SEARCH_KEY` and `SKIMVOLE_ADMIN_KEY` from the environment, then from the `.env` at the
project's top.
