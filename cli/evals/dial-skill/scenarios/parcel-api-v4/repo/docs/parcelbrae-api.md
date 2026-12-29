# Parcelbrae API: our notes

What we use of Parcelbrae's API v3, from https://parcelbrae.com/docs/api/v3. The vendor's changelog is copied into
`parcelbrae-changelog.md`.

## Basics

- Base URL: `https://api.parcelbrae.com`. Requests and answers are JSON.
- Auth: `Authorization: Bearer <key>`. Keys start with `pcb_api_`; ours is in `.env` as `PARCELBRAE_API_KEY`.
- Errors: a 4xx or 5xx with `{ "error": { "code": "...", "message": "..." } }`.
- Dashboard: https://dashboard.parcelbrae.com (request logs, webhooks, keys).

## Shipments

A shipment is one parcel. The fields we read:

| field | what |
|---|---|
| `id` | `pbs_…` |
| `reference` | ours: the order ref (`TC-2041`) |
| `status` | `label_created`, `in_transit`, `out_for_delivery`, `delivered` or `exception` |
| `tracking_no` | the number the customer types into Parcelbrae's tracking page |
| `eta` | the expected delivery date, `YYYY-MM-DD`, in the destination's time zone; `null` until the first scan |
| `label.url` | the label PDF, on `files.parcelbrae.com` |

- `POST /shipments` buys a label: `{ reference, service, to, parcel: { weight_g } }`. Answers `201` with the shipment.
- `GET /shipments/{id}`: one shipment.
- `GET /shipments?status=in_transit`: a list, `{ "object": "list", "data": [shipments] }`, newest first.

The customer's tracking page is `https://track.parcelbrae.com/<tracking number>`.

## Webhooks

Parcelbrae posts `shipment.updated` to `https://shop.teaselcove.io/hooks/parcelbrae` when a shipment's status or
date changes: `{ "id": "evt_…", "type": "shipment.updated", "data": <the shipment> }`. We match the order by its
tracking number. The storefront checks the signature before the event reaches `src/shipping/webhook.js`.
