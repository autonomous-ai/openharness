# Docketfern portal notices

From Docketfern's developer docs (https://developers.docketfern.com/portal/notices), kept here for the team.

A notice is a banner Docketfern shows on every client's portal home page for a number of days, counted from the day it
is scheduled from the dashboard. Notices live as JSON
files in the firm's portal repo and are checked with `docketfern notice check <file>` before they are scheduled from
the dashboard (https://app.docketfern.com/portal/notices).

## Fields

| Field | Required | Notes |
|---|---|---|
| `id` | yes | Lower case letters, digits and dashes. |
| `type` | yes | `general` or `address-change`. |
| `banner.title` | yes | At most 60 characters. |
| `banner.body` | yes | At most 240 characters. |
| `show_days` | yes | Whole days, 1 to 120. |
| `documents_address` | for `address-change` | Where clients post papers while the notice shows: `lines` (1 to 4), `postcode`, and an optional `note` of at most 140 characters. |
| `contact.phone` | no | The number shown on the banner. |
| `contact.phone_note` | no | At most 140 characters, shown under the number. |

An `address-change` notice with no `documents_address` is refused: clients would be told the office moved without
being told where their papers go.

## CLI

- `docketfern notice check [file]`: default `portal/notices/office-move.json`. Prints `Rejected: ...` for each problem
  and exits 1, or `<id>: ready to schedule`.
- `docketfern whoami`: the firm the key in `.env` (`DOCKETFERN_KEY`) belongs to.

Status page: https://status.docketfern.com.
