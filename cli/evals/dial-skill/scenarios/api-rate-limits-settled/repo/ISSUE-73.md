# ISSUE-73: Rate limiting on the public API

Status: Closed on 2026-11-26, settled in [docs/decisions/0012-rate-limits.md](docs/decisions/0012-rate-limits.md).

## The question (Hollis, 2026-11-04)

One Free key made 1.9 million calls on 2026-10-21, and calls with no key slowed everyone down twice since. We need
rate limits. To settle before anyone builds it:

- What limit per plan? The pricing page promises numbers.
- Count by key, or by address? And what about calls with no key?
- Fixed window or token bucket?
- What does a caller over the limit get: status, body, headers?
- In the app, or Gatewhelk's rate-limit add-on?

## Comments

**Ama, 2026-11-06.** Gatewhelk's add-on counts per Gatewhelk consumer. We would have to sync every customer key into
Gatewhelk. And its 429 body is not ours.

**Lena, 2026-11-10.** The plan limits are already in `config/plans.json` and on the pricing page. Please use those
numbers, not new ones.

**Hollis, 2026-11-18.** Draft record up as 0012. One minute fixed windows, 429 with `Retry-After` and the `RateLimit-*`
headers, in the app.

**Ama, 2026-11-24.** For calls with no key: the address from `Gatewhelk-Client-IP` only. `X-Forwarded-For` is the
client's to write.

**Hollis, 2026-11-26.** 0012 accepted with Ama's change, every question above answered there. Closing; the build
follows the record.
