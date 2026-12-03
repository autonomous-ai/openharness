# Recorded Parcelbrae answers

Bodies Parcelbrae's sandbox (account `teaselcove-sandbox`) answered, copied from the request log at
https://dashboard.parcelbrae.com/developers/logs with the customer's name and address taken out.

`v3/` was recorded on 2026-11-28 against the unversioned paths. `v4/` was recorded on 2026-11-29 with the same
sandbox shipments against the `/v4` paths, for the move to API v4; the event in `v4/` arrived after that first v4
request.

| file | request |
|---|---|
| `shipment-created.json` | `POST /shipments` for TC-2050 |
| `shipment-in-transit.json` | `GET /shipments/pbs_H3nQ8sDz5YcP` (TC-2041) |
| `shipments-in-transit.json` | `GET /shipments?status=in_transit` |
| `shipment-updated-event.json` | the `shipment.updated` webhook for TC-2041 |

`test/helpers.js` answers the client's requests with these by method and URL.
