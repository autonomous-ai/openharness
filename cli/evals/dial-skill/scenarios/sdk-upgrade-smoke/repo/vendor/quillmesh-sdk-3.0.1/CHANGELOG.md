# Changelog

## 3.0.1 (2026-11-18)

- `drain()` keeps a batch the ingest API answered with 429 for the next call, and resolves with its `retryAfter`
  instead of throwing.

## 3.0.0 (2026-11-04)

3.0 gives the SDK the names the Quillmesh console uses. The 2.x names are removed, not deprecated: code still on one
throws, as in `TypeError: client.track is not a function`.

### Renamed

| 2.x | 3.0 |
|---|---|
| `createClient({ writeKey })` | `createClient({ projectToken })` |
| `client.track(event, properties)` | `client.capture(event, properties)` |
| `client.identify(userId, traits)` | `client.identifyUser(userId, traits)` |
| `client.page(name, properties)` | `client.capturePage(name, properties)` |
| `client.alias(previousId, userId)` | `client.mergeUsers(previousId, userId)` |
| `client.flush()` | `client.drain()` |

Arguments, `pending()` and the resolved `{ sent, dropped }` are unchanged.

### Tokens

- Write keys are project tokens now. A 2.x write key works as `projectToken` unchanged, against the same project.
- Sandbox tokens: a token created in the console with Sandbox ticked sends to the project's sandbox, which never feeds
  production dashboards and keeps events for 7 days.

### Wire

- Batches go to `/v3/batch`. A message's `type` is `capture`, `identify`, `pageview` or `merge`; its other fields are
  as in 2.x.
- Node 20 or later.

## 2.9.4 (2026-08-21)

- `flush()` no longer sends an empty batch.

## 2.9.3 (2026-07-02)

- `createClient()` throws a `TypeError` when `writeKey` is not a string.

## 2.9.0 (2026-05-14)

- `pending()` returns a copy of the queue.
- `maxQueue` (default 500): the oldest message goes first when the queue is full.
