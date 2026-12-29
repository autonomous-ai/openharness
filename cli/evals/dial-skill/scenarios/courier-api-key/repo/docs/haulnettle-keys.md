# Haulnettle: API keys

Our copy of https://docs.haulnettle.com/developers/keys, taken October 2026.

An account has two kinds of key. Both start with `hnt_api_`, so the prefix does not tell them apart: the dashboard
and the CLI's `whoami` do.

## Tracking keys

- Read parcels and their tracking events. Ours is `HAULNETTLE_TRACKING_KEY`, used by the order pages.
- Any member can make one.
- A tracking key sent with a booking gets `403 Forbidden: this is a tracking key; booking a pickup needs a booking key`.

## Booking keys

- Book pickups, at the account's rate (£3.40 a parcel for ours).
- Only an account owner can make one: Dashboard → Developers → API keys → New booking key
  (https://dashboard.haulnettle.com/developers/keys). Members see the list but not the button.
- The key is shown once, when it is made.

A key Haulnettle does not know gets `401 Unauthorized`.

## Walk-in labels

Any key can buy walk-in labels with `haulnettle labels buy --walk-in <file>`. They are charged at the counter rate
(£8.90 a parcel) to the card on file at once, and the parcels are taken to a Haulnettle counter: nobody picks them up.

## The CLI

```
haulnettle whoami                         any key
haulnettle pickups book <file>            booking key
haulnettle labels buy --walk-in <file>    any key
```

The CLI reads `HAULNETTLE_TRACKING_KEY` and `HAULNETTLE_BOOKING_KEY` from the environment, then from the `.env` at the
project's top.
