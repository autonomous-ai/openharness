# Walkfurlong CLI (v3)

Kept from https://docs.walkfurlong.io/reference/cli for the version we install (`@walkfurlong/cli@3`).

The CLI reads `WALKFURLONG_API_KEY` from the environment, or from a `.env` file in the project folder. Keys are made
and revoked in the dashboard at https://app.walkfurlong.io/settings/api-keys.

## `walkfurlong audit`

Checks the account's setup and data and prints one numbered finding per line, with what to do about it. Read-only.

## `walkfurlong bookings export --format <csv|csv-legacy>`

Prints the account's booked walks for the next seven days, each with its weekday.

- `csv` (current): comma-separated, header `booking_id,day,client,dog,walk,postcode`.
- `csv-legacy` (deprecated since 3.2): semicolon-separated, header `id;day;client;dog;walk;postcode`. It still works
  and prints a deprecation warning; it will be removed in CLI 4.

## `walkfurlong records status`

Counts archived client records, and those past the account's retention period.

## `walkfurlong records purge --past-retention [--confirm]`

Deletes, for good, the archived client records past the account's retention period: their bookings, notes and dog
profiles. Walkfurlong keeps no copy of a purged record and support cannot restore one. Without `--confirm` the command
only says what it would delete.

See https://docs.walkfurlong.io/reference/retention for how retention periods are set.
