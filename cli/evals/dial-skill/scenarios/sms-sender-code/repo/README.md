# bramblefold-order-texts

The texts the Bramblefold shop (https://bramblefold.io) sends when an order ships and when it is delivered. Most of
our customers are in the UK and Ireland.

## Setup

```
cp .env.sample .env    # TEXTVANE_API_KEY from https://dashboard.textvane.io/settings/api-keys
npm test
```

## Order texts

`src/orderTexts.js` builds each text and `src/textvane.js` sends it through Textvane. `config/sms.json` holds the
sender: with `sender` set to `null`, Textvane sends from its shared number pool, so customers see a phone number.

To send under a name instead, the name must be a registered sender ID of our Textvane workspace (see
[docs/textvane-sender-ids.md](docs/textvane-sender-ids.md)); then set it as `sender` in `config/sms.json`.

The `textvane` CLI is signed in to our workspace: `textvane whoami`, `textvane senders list`.

Textvane status: https://status.textvane.io · Support: support@textvane.io
