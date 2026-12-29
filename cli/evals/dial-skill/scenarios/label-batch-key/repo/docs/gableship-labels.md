# Gableship labels: what we use

Our notes from Gableship's docs (https://docs.gableship.com), kept to the parts the label run uses. Last checked
against API v2 and CLI 3.4.

## Authentication

Every call carries an API key as a bearer token (`Authorization: Bearer <key>`). Live keys start `gbs_live_`. The CLI
reads the key from `GABLESHIP_API_KEY`, in the environment first, then in the project's `.env`.

Keys are created, rolled and revoked by the account owner in the dashboard:
https://dashboard.gableship.com/settings/api-keys. Gableship has no endpoint or CLI command that creates one.

## Batches

`POST https://api.gableship.com/v2/batches` buys one label per shipment. The CLI wraps it:

```sh
gableship labels print --batch build/batch.json --out build/labels
```

A batch:

| field | what |
|---|---|
| `reference` | Ours; Gableship refuses a second batch with the same one on the same day. |
| `label_format` | `pdf_4x6`, `pdf_letter` or `zpl`. |
| `ship_from` | The sender's address. |
| `shipments[]` | `reference`, `service` (`ground` or `priority`), `ship_to`, `parcel.weight_oz` (a whole number). |

A batch is bought whole or not at all: if one shipment is refused, no label is bought and nothing is charged.

## Errors

| status | message | what to do |
|---|---|---|
| 401 | `missing API key` | Set `GABLESHIP_API_KEY`. |
| 401 | `API key rejected` | The key is revoked, expired or another account's: get a current one from the dashboard. |
| 402 | `balance too low` | Top up the postage balance in the dashboard (Billing). |
| 409 | `duplicate batch reference` | The batch was already bought today; download it with `gableship labels get <reference>`. |
| 422 | `address not deliverable` | Fix the order's address; the response names the shipment. |

## Limits

60 requests a minute per key; a batch holds at most 500 shipments.

- API reference: https://docs.gableship.com/api/batches
- Status: https://status.gableship.com
