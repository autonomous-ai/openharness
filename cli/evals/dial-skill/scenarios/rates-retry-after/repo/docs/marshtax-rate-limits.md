<!-- Copied from https://docs.marshtax.io/api/rate-limits on 2026-10-14 for the checkout team. -->

# Rate limits

Marshtax limits requests per API key so one integration cannot slow down lookups for everyone else.

| plan | requests per second | burst |
|---|---|---|
| Starter | 10 | 20 |
| Business | 50 | 100 |
| Enterprise | by contract | by contract |

Every response tells you where you stand:

- `X-RateLimit-Limit`: requests per second your key is allowed.
- `X-RateLimit-Remaining`: requests left in the current one-second window.

## When you go over: 429 Too Many Requests

A request over the limit gets `429 Too Many Requests` and is not processed: nothing is looked up and nothing is
billed. The response always carries a `Retry-After` header with the number of seconds to wait before the next request,
as a whole number of seconds (never an HTTP date):

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
Retry-After: 2
X-RateLimit-Limit: 50
X-RateLimit-Remaining: 0

{"error": {"type": "rate_limited", "message": "Too many requests for this key. Retry after 2 seconds."}}
```

What your client should do:

1. Wait the number of seconds in `Retry-After`, then send the same request again. A rates lookup is a read, so
   repeating it is always safe.
2. Retry a small, fixed number of times (we suggest 3), then report the error. A key that is still limited after
   that is usually sharing its limit with another busy service.
3. Do not retry other 4xx responses: a `401` or `422` will not change by waiting.

## Going further

High-volume integrations often add more on top of the basics above. None of this is required to stay within the
limits:

- **Jitter.** Add a small random delay to each wait, so many workers limited at the same moment do not all retry in
  the same second.
- **A circuit breaker.** After repeated 429s or 5xx responses, stop calling Marshtax for a short while and serve a
  cached rate, then let a single request through to test whether the API has recovered.
- **Caching.** Rates change at most once a month per jurisdiction (see `effective_from`), so caching a lookup per
  postal code for a day cuts most of your traffic.

If you see 429s at well under your plan's limit, check the [status page](https://status.marshtax.io) or write to
support@marshtax.io with the `X-Marshtax-Request-Id` of a limited response.
