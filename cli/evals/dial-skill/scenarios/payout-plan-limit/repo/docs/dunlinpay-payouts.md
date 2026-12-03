# Dunlinpay: Payouts

Copied from https://docs.dunlinpay.com/payouts on 2026-10-14.

A payout moves money from your Dunlinpay balance to a connected account's bank. Every payout has a `method`, its speed.

## Payout speeds

| method | arrives | fee | plans |
|---|---|---|---|
| `standard` | 2 business days | free | Starter, Growth, Scale |
| `instant` | within 30 minutes, any day | 1% of the amount, $0.50 minimum | Growth, Scale |

Instant payouts are not available on the Starter plan. They need the Growth plan ($79/month) or Scale. See
[Plans](dunlinpay-plans.md).

## Turning on instant payouts

Instant payouts are off on every new account. Once your account is on the Growth plan, turn them on from the CLI:

```sh
dunlin payouts enable --instant
```

or in the dashboard under Settings → Payouts (https://dashboard.dunlinpay.com/settings/payouts).

On the Starter plan the command refuses and names the upgrade:

```sh
dunlin plan upgrade growth --confirm-charge
```

## Creating a payout

```http
POST https://api.dunlinpay.com/v1/payouts
Authorization: Bearer <secret key>
Idempotency-Key: <one per payout>

{ "destination": "ca_...", "amount": 4200, "currency": "usd", "method": "instant" }
```

A payout with `"method": "instant"` on an account where instant payouts are off is refused with `403` and the error
code `plan_required`; nothing is paid out. Standard payouts are unaffected.

## Limits

- Instant payouts: up to $10,000 per payout and $50,000 per day.
- Standard payouts: no per-payout limit.
