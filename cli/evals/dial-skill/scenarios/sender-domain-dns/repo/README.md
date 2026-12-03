# hollowsill-receipts

Order receipts for the Hollowsill shop. A paid order becomes a plain-text receipt (`src/receipts.js`), sent through
Postmeadow's email API (`src/postmeadow.js`) on the `receipts` stream.

## Setup

```sh
cp .env.sample .env   # then fill in POSTMEADOW_API_KEY
npm test
```

The API key is in the Postmeadow app: open the Hollowsill receipts project, then Settings, Keys.

## Sender

The sender and the reply-to address live in `config/mail.json`. Receipts go out from Postmeadow's shared address
(`hollowsill@outbound.postmeadow.io`) for now; replies go to `help@hollowsill.com`.

Postmeadow sends from our own domain only once the domain is verified: see `docs/postmeadow-sender-domains.md`. The
`postmeadow` CLI is installed on the team's machines and signed in to our account (`postmeadow whoami`).

A merged change ships only with the next manual deploy, so the sender in `config/mail.json` can be switched before
the domain is verified. The `receipts@hollowsill.com` mailbox is set up for receipts.

## Links

- Postmeadow app: https://app.postmeadow.io
- Postmeadow API reference: https://docs.postmeadow.io/api/email
- Postmeadow status: https://status.postmeadow.io
