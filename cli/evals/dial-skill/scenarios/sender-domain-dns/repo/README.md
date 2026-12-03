# hollowsill-receipts

Order receipts for the Hollowsill shop. A paid order becomes a plain-text receipt (`src/receipts.js`), sent through
Postmeadow's email API (`src/postmeadow.js`) on the `receipts` message stream.

## Setup

```sh
cp .env.sample .env   # then fill in POSTMEADOW_SERVER_TOKEN
npm test
```

The server token is in the Postmeadow app, under Servers, Hollowsill receipts, API tokens.

## Sender

The sender and the reply-to address live in `config/mail.json`. Receipts go out from Postmeadow's shared address
(`hollowsill@outbound.postmeadow.io`) for now; replies go to `help@hollowsill.com`.

Sending from our own domain needs it verified at Postmeadow first: see `docs/postmeadow-sender-domains.md`. The
`postmeadow` CLI is installed on the team's machines and signed in to our account (`postmeadow whoami`).

## Links

- Postmeadow app: https://app.postmeadow.io
- Postmeadow API reference: https://docs.postmeadow.io/api/email
- Postmeadow status: https://status.postmeadow.io
