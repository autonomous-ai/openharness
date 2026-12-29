# Dovetrove inbox

Turns mail sent to support@dovetrove.io into support tickets. Kelpmail receives the mail for us and posts each message to
the inbox's `POST /inbound` route, signed with the route's secret; the inbox checks the signature, files a ticket and
acknowledges the message so Kelpmail stops retrying it.

## Development

Setting up a fresh clone, and running the inbox against Kelpmail's local emulator: [docs/local-dev.md](docs/local-dev.md).

```
npm run dev          # the inbox, after npm run dev:check
npm run dev:check    # names any setting that is missing
npm run kelpmail:local
npm test
```

How Kelpmail delivers and signs: [docs/kelpmail-inbound.md](docs/kelpmail-inbound.md).

## Production

The inbox runs at inbox.dovetrove.io. Its settings come from the deploy's secrets, never from a file:

- `KELPMAIL_API_BASE`: `https://api.kelpmail.io`
- `KELPMAIL_SIGNING_SECRET`: the support route's secret, in the Kelpmail dashboard under Inbound → Routes → support →
  Signing secret. Only the on-call can view it; rotating it there breaks deliveries until the deploy has the new one.
- `PORT`: set by the platform.

Links:

- Dashboard: https://dashboard.kelpmail.io/inbound/routes
- Kelpmail status: https://status.kelpmail.io
- On-call: ops@dovetrove.io
