# Parcelbrae API changelog

Copied from https://parcelbrae.com/docs/changelog on 2026-11-30.

## v4 (2026-11-17)

API v4 renames two shipment fields and moves every endpoint under a versioned base path. Nothing else changes for v3
accounts: keys, ids, statuses, labels, list filters and error bodies stay as they are.

### Breaking

- **Base path.** Every endpoint moves under `/v4`: `https://api.parcelbrae.com/v4/shipments`,
  `https://api.parcelbrae.com/v4/shipments/{id}`. The unversioned paths keep answering as v3 until 2027-05-31.
- **`tracking_no` is renamed `tracking_number`** on shipments, in answers and in webhook events.
- **`eta` is renamed `estimated_delivery`** on shipments, in answers and in webhook events. Still a date,
  `YYYY-MM-DD`, in the destination's time zone, and still `null` before the first scan.

### Webhooks

- `shipment.updated` events carry the shipment with v4 names once your account has made its first request to a `/v4`
  path. There is nothing to switch in the dashboard, and the event's envelope (`id`, `type`, `data`) is unchanged.

### Moving from v3

1. Point your client at `https://api.parcelbrae.com/v4`.
2. Read `tracking_number` where you read `tracking_no`, and `estimated_delivery` where you read `eta`, in answers and
   in webhook handlers.
3. The tracking page stays `https://track.parcelbrae.com/<tracking number>`.

## v3.6 (2026-08-04)

- Shipments gain the `exception` status for parcels the carrier could not deliver (damaged, refused, address
  unknown). Earlier they stayed `in_transit`.

## v3.5 (2026-05-12)

- `GET /shipments` takes `status` to filter the list.
- Labels are served from `files.parcelbrae.com`; old label links redirect there.

## v3.4 (2026-02-02)

- `POST /shipments` accepts `parcel.weight_g` in grams. `parcel.weight_kg` still works and is no longer documented.
