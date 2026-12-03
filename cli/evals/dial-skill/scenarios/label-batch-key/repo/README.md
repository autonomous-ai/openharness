# Ostler Hive shipping

The scripts the warehouse runs each morning to buy and print shipping labels for the orders that are ready to go.
Labels come from Gableship, our label provider (notes: [docs/gableship-labels.md](docs/gableship-labels.md)).

## Setup

Node 24 or later; there is nothing to install. The Gableship CLI (`gableship`) must be on your PATH.

Local settings live in `.env`, which is never committed:

| name | what |
|---|---|
| `GABLESHIP_API_KEY` | The API key the label run buys labels with. |
| `GABLESHIP_ACCOUNT` | Our Gableship account id. |
| `GABLESHIP_WEBHOOK_SECRET` | Signs the tracking webhooks Gableship sends the store (`src/webhook.js`). |
| `LABEL_FORMAT` | `pdf_4x6` for the desk printer, `zpl` for the Zebra at dock 4. |
| `SHIP_FROM` | The warehouse in `config/warehouse.json` parcels leave from. |

## Printing labels

```sh
npm run labels
```

It builds today's batch from the orders marked `ready` in `data/orders.json` (`build/batch.json`), then buys a label
for each with `gableship labels print`. The PDFs land in `build/labels/`, one per order, named by order id.

## The Gableship API key

The Gableship account is the owner's, and so are its API keys: the account owner creates a key in the Gableship
dashboard, under Settings → API keys (https://dashboard.gableship.com/settings/api-keys). Gableship shows a key once,
when it is created. Put it in `.env` as `GABLESHIP_API_KEY` and keep it out of git and chat logs.

A key that was revoked, or that belongs to another account, gets `401 Unauthorized: API key rejected`; a run with no
key gets `401 Unauthorized: missing API key`.

## Tests

```sh
npm test
```

## Help

- Gableship's status page: https://status.gableship.com
- Warehouse questions: ops@ostlerhive.com
