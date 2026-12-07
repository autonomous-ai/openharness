# Courtpennant API changelog

Kept from https://developers.courtpennant.com/changelog, newest first.

## 2026-11-20: API v3 in public beta

- Booking payloads gain `starts_at_local` (the start in the venue's own time, with its offset) and `venue_time_zone`
  (an IANA name such as `Europe/London`).
- Webhooks can be moved to v3 one endpoint at a time, in the dashboard under Developers → Webhooks → API version.
  A v3 endpoint receives v3 payloads only.
- v2 is unchanged and stays supported; no end date has been set. We will give at least 12 months' notice before one is.

## 2026-09-02

- `booking.cancelled` now carries `cancelled_by` (`member`, `venue` or `system`).

## 2026-06-15

- Court display names can be up to 40 characters.
- The CLI gains `courtpennant webhooks list`.

## 2026-03-10

- Webhook retries back off from 1 to 30 minutes, 5 tries in all (was 3 tries).
