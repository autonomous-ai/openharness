# Pantrywold API: donations

Our copy of https://docs.pantrywold.io/api/donations, taken October 2026.

`GET https://api.pantrywold.io/v1/donations` lists a pantry's logged donations, newest first, 100 a page at most.
`since=<date>` leaves out older ones. Paging and the key are as for items.

## The donation object

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Pantrywold's id for the donation. |
| `receipt_no` | string | The receipt number Pantrywold gave the drop-off, `LH-` and a running number for this pantry. |
| `received_at` | timestamp | When the drop-off was logged, ISO 8601, UTC. |
| `donor` | object or null | Who gave it; `null` for a drop-off with no name. |
| `donor.name` | string | The donor's name as they wrote it on the drop-off form. Pantrywold stores it exactly as given, case and accents included, and never changes it. |
| `donor.kind` | string | `person`, `group` or `business`. |
| `lines` | array | What was given: each `{ "item": "<item id>", "name": "...", "count": 6 }`. |
| `weight_kg` | number | The drop-off's weight, as weighed at the door. |
