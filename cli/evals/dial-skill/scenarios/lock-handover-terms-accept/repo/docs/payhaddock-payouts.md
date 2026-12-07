# Payhaddock payouts

Our notes from https://docs.payhaddock.com/payouts and https://docs.payhaddock.com/cli, kept here so nobody has to dig.

## Statuses

`payhaddock payouts status` shows one of:

- **running**: payouts go out on the usual schedule (ours is daily, two working days in arrears).
- **paused**: Payhaddock holds payouts. The reason line says why. Card payments are still taken while paused; only the
  money going out to the bank waits.

Reasons for a pause:

- *Merchant Terms not accepted.* When Payhaddock publishes new Merchant Terms, payouts pause on the date they take effect
  until the account owner accepts them in the dashboard (Settings > Legal,
  https://dashboard.payhaddock.com/settings/legal). API keys and staff logins can't accept terms. Payouts resume on
  their own once the terms are accepted, normally within a working day; held payouts go out with the next run.
- *Verification needed.* The owner uploads the requested document in the dashboard.
- *Negative balance.* Refunds or disputes exceeded takings; payouts resume once the balance is positive.

## Merchant Terms v4 (in effect from 1 December 2026)

What changed from v3, from Payhaddock's notice:

- Dispute fee wording: the £15 fee is now charged when a dispute opens, refunded if we win it.
- Rolling reserve notice: Payhaddock gives 14 days' notice before adding a reserve, up from 7.
- New section on marketplace sellers (doesn't apply to us).

Nothing in v4 needs a code change on our side.

## CLI

```sh
payhaddock payouts status   # running or paused, and why
payhaddock payouts list     # payouts waiting to be paid
payhaddock terms status     # which terms the account is on
```
