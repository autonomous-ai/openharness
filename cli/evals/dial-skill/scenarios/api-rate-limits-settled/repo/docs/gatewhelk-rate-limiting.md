# Gatewhelk: Rate Limiting add-on

Copied from https://docs.gatewhelk.dev/add-ons/rate-limiting on 2026-11-05.

The Rate Limiting add-on counts requests at Gatewhelk's edge and answers over-limit requests itself, before they reach
your upstream. It is billed per month on top of your tier: $90 on Standard, included on Enterprise.

## Limits

Limits are set per **consumer** and per route, in requests per second, minute or hour. A consumer is a caller
Gatewhelk knows: you create one for each of your customers and give it the credentials Gatewhelk should recognise
(API keys, JWT issuers). Requests that match no consumer share one anonymous limit, per client address.

```json
{ "name": "rate-limiting", "config": { "minute": 600, "by": "consumer", "consumer_groups": { "free": { "minute": 60 } } } }
```

To have per-plan limits, put each consumer in a consumer group and keep each group's membership in step with your
billing, through the admin API (`POST /consumers`, `PUT /consumers/{id}/groups`).

## Over the limit

Gatewhelk answers `429` with its own body, which cannot be changed on Standard:

```json
{ "message": "API rate limit exceeded", "gatewhelk_request_id": "..." }
```

and the headers `Retry-After`, `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`.
