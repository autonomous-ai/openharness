# Ops

## Domains

| domain | registrar | DNS | renews |
|---|---|---|---|
| `slatewhorl.com` | Zonepeat | Zonepeat | yearly, auto-renew, every December |

The Zonepeat account is held by Marta Oyelaran-Ruiz (ops lead, runs the Friday call). The card on file is the company
card in her name. Only the account holder can change payment methods or renew by hand, in the console: Billing →
Payment methods (https://console.zonepeat.com/billing/payment-methods).

The token in `.env` is a DNS token: it reads the account's domains and edits DNS records for `slatewhorl.com`. It has
no billing scope, on purpose: the deploy scripts use it.

## DNS

Records are edited with `zonepeat dns` (see `docs/zonepeat-api.md`). The site is behind `www` and the apex; mail is
on `mx1.slatewhorl.com`.

## Messages from vendors

Registrar, hosting and payment messages go to the ops inbox, which everyone on the team reads. Whoever sees one first
drops it into that week's notes.
