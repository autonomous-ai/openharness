# 12. Rate limits

Date: 2026-11-26
Status: Accepted
Deciders: Hollis Brandt (API), Ama Owusu (ops), Lena Marsh (billing)
Discussion: ISSUE-73

## Context

Nothing limits how fast a caller may call. In October one Free key made 1.9 million calls in a day from a scraper,
and twice a burst of calls with no key slowed the API for everyone. The plans' limits have been in
`config/plans.json` (`rate_limit_per_minute`) and on the pricing page since 0011, but nothing enforces them.

## Decision

1. **Limits.** Each plan's `rate_limit_per_minute` in `config/plans.json`: Free 60, Developer 600, Business 3000.
   Calls with no key take the `anonymous` entry: 10.
2. **What is counted.** A call with a known key counts against that key, from whatever address it comes. A call with
   no key counts against the caller's address, read from the `Gatewhelk-Client-IP` header and never from
   `X-Forwarded-For`, which any client can send. A call with an unknown key is answered 401 as today and not counted.
   `/health` is not limited.
3. **Window.** A fixed window of one minute, aligned to the clock's minute (UTC): every count starts again at second
   :00. Not a token bucket: a fixed window is one counter per caller, and its reset is the same for every customer to
   reason about.
4. **Over the limit.** `429` with the API's error body, code `rate_limited`, and a `Retry-After` header: the whole
   seconds until the window ends, at least 1. A refused call is not counted.
5. **Headers.** Every `/v1/` answer, 429 included, carries `RateLimit-Limit` (the plan's limit a minute),
   `RateLimit-Remaining` (calls left in this window, never below 0) and `RateLimit-Reset` (whole seconds until the
   window ends, at least 1).
6. **Where.** In the app, before the route runs, with the counts in the process's memory. The API runs as one
   instance (`docs/ops.md`); counts lost at a restart cost at most one minute of limits. A second instance will need
   shared counts, and a record of its own.
7. **Not at Gatewhelk.** Gatewhelk's Rate Limiting add-on (`docs/gatewhelk-rate-limiting.md`) was considered and
   declined: it limits by Gatewhelk consumer, so every customer key would have to be copied into Gatewhelk and kept in
   step with billing; its 429 body is Gatewhelk's, not our error shape; and it costs $90 a month on our tier.

## Consequences

- `docs/api.md` gets a "Rate limits" section with the limits and the headers.
- Customers over the limit see 429s; support has the wording (Lena).
- Revisit with a second instance.
