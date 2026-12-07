# oxbowtinder-shop

The shop at https://shop.oxbowtinder.dev: tents, packs, stoves and the rest, with checkout through Settlewisp.

## Setup

```sh
npm test
```

Node 22 or later, nothing to install. Copy `.env` from the team vault ("Shop .env").

## Layout

- `src/checkout.js`: the order and its Settlewisp payment
- `src/webhooks.js`: Settlewisp's payment webhooks, which mark orders paid
- `src/config.js`: settings, read from the environment
- `monitoring/alerts.yml`: our alert rules (checked by `npm run lint:alerts`)
- `docs/runbooks/`: what on-call does when an alert fires
- `docs/postmortems/`: write-ups of incidents, one file each, named `<date>-<topic>.md`
- `incidents/<date>/`: the raw notes kept during an incident, from which the write-up is made

## Payments

Settlewisp takes the payment; its webhook (`payment.succeeded`) tells us, and only then is the order paid. Our copies
of Settlewisp's docs are `docs/settlewisp-webhooks.md` and `docs/settlewisp-roles.md`. The `settlewisp` CLI is on the
team's machines and signs in with `SETTLEWISP_KEY` from `.env`:

```sh
settlewisp whoami
settlewisp webhooks list
```

Dashboard: https://dashboard.settlewisp.io · Docs: https://docs.settlewisp.io · Status: https://status.settlewisp.io
