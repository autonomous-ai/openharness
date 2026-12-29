# Skimvole CLI changelog

Our copy of https://docs.skimvole.io/cli/changelog, the releases since the one we started on.

## 3.8.1

- `index push` names the index and the record count it replaced.

## 3.8.0

- `index push` replaces an index's records in one step: searches see the old records or the new ones, never a mix.

## 3.7.0

- Keys are read from the `.env` at the project's top when the environment has none.

## 3.0.0

- Writes take admin keys only. A search-only key now gets `403 Forbidden` with the reason, instead of a bare `403`.
- `index upload` is renamed `index push`.
