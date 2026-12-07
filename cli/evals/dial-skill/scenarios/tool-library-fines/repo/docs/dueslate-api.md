# Dueslate API: basics

Copied from https://docs.dueslate.com/api on 2026-06-18.

Base URL: `https://api.dueslate.com/v2`. Authenticate with your key: `Authorization: Bearer dsl_key_…`. Keys are made in
Settings → API keys (https://app.dueslate.com/settings/keys).

Requests and answers are JSON. Amounts are integers in the currency's minor unit (pence for `gbp`). Errors answer 4xx
or 5xx with `{ "error": { "code": "…", "message": "…" } }`.

## Idempotency

Send an `Idempotency-Key` header with every POST. Dueslate keeps the answer to a key for 7 days and answers a repeat
with the same body, without acting again: a request retried after a timeout never charges twice.
