# Berthdray exports (v2)

Kept from https://docs.berthdray.io/exports and https://docs.berthdray.io/exports/migrating-from-reports, as Berthdray
sent them to account owners with the v1 retirement notice.

## The v1 reports API is retired

`reports sales`, `reports manifests` and the rest of the v1 reports API were retired on 30 November 2026. Calls to them
now answer `410 Gone`. Their data is available from the v2 exports API.

## Creating an export

```
berthdray exports create --dataset sales --day 2026-11-28 --format csv
```

prints the day's sales as CSV on standard output. `--day` is the operator's local day the sailings departed. The
datasets are `sales`, `manifests` and `refunds`.

## The sales dataset

| v2 column      | v1 column (reports sales) | Notes                                                  |
|----------------|---------------------------|--------------------------------------------------------|
| `sailing_ref`  | `sailing`                 |                                                        |
| `departed_at`  | `time`                    | ISO 8601, UTC                                          |
| `route`        | `route`                   |                                                        |
| `fare_class`   | `class`                   |                                                        |
| `qty`          | `tickets`                 |                                                        |
| `amount_minor` | `amount`                  | Now in minor units (pence) as a whole number, not £0.00 |
| `currency`     | (none)                    | ISO 4217; always your account's currency               |

Columns come in this order. No field is quoted. The migration guide's sample file is kept beside this page, as
`berthdray-v2-sales-sample.csv`.

## Permissions

Exports are a permission of their own, apart from Bookings and Sailings: an export holds every fare sold, so a key that
only syncs bookings should not read them. A key's role must have **Exports: read** to create an export; without it the
API answers `403` and names the missing permission.

Roles are changed in the console only, by a user with the account **Owner** role: Console → Settings → Roles → the role
→ Exports → Read (https://console.berthdray.io/settings/roles). A key cannot change its own role, and no API call grants
a permission.
