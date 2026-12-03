# teaselcove-shop

Orders and shipping for the Teasel Cove tea shop (https://shop.teaselcove.io). The storefront and the packing room's
tools both import from here.

## Running

```sh
cp .env.sample .env   # then fill in PARCELBRAE_API_KEY
npm test
npm run late-parcels  # parcels in transit past their delivery date, for the morning stand-up
```

The tests never reach Parcelbrae: they answer the client with requests we recorded from its sandbox
(`test/fixtures/parcelbrae/`).

## Shipping

We ship with Parcelbrae and call its REST API directly, with no SDK.

- `src/parcelbrae/client.js`: the API client. Every request goes through `send`, so tests can answer it.
- `src/shipping/`: buying labels, refreshing tracking, and the `shipment.updated` webhook.
- `src/emails/`, `src/pages/`: what the customer sees of a parcel.
- `src/reports/shipments-csv.js`: the weekly export for the packing room.
- `src/jobs/late-parcels.js`: parcels that missed their date.

Our notes on the API are in `docs/parcelbrae-api.md`; Parcelbrae's own changelog is copied into
`docs/parcelbrae-changelog.md`. Vendor support: https://parcelbrae.com/support.

Owner: Tamsin Achebe (shop platform).
