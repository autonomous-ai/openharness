# Gatewhelk changelog

Copied from https://docs.gatewhelk.dev/changelog on 2026-11-05, the entries since we started using Gatewhelk.

## 2026-10-14

- Rate Limiting: the `RateLimit-*` headers follow the IETF draft's names; `X-RateLimit-*` is gone.

## 2026-07-01

- `client-ip` drops a `Gatewhelk-Client-IP` header sent by the client before setting its own.
- Upstream retries no longer retry a request the upstream answered with a 5xx.

## 2026-04-22

- Request logs keep 30 days on Standard (was 7).
