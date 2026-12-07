# lichen-store

## Deprecated (2026-08-01)

lichen-store is no longer maintained and gets no more releases, security fixes included. Its successor is
**lichendb** 1.x, by the same authors: the same `open`, `get`, `put` and `delete`, plus transactions and a quota check.
Moving over: replace the import and call `await db.ready` once after `open`.

## 0.8.3 (2025-04-09)

- Fix: `delete` on a missing key no longer throws in Safari.

## 0.8.0 (2024-10-14)

- `keys()` lists a store's keys.
