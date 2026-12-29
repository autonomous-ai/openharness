# Quiltgather orders

The mail the Quiltgather shop sends about an order: the confirmation, the dispatch note with its tracking link, and
the refund note. Each is built in `src/` and sent through Postwrasse (`src/postwrasse.js`) from
orders@quiltgather.com.

## Setup

Copy `.env.sample` to `.env` and put in the shop's Postwrasse key. Keys are made in Postwrasse's Settings → Keys
(see `docs/postwrasse-keys.md`).

## Commands

```sh
npm test               # builds every message and checks it; nothing is sent
postwrasse activity    # what our key sent in the last hour
postwrasse keys list   # the account's keys
```

Team notes, and who does what: `NOTES.md`.
