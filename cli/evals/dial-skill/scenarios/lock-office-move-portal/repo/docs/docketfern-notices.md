# Docketfern portal notices

From Docketfern's developer docs (https://developers.docketfern.com/portal/notices), API version 2026-10, kept here
for the team.

A notice is a banner Docketfern shows on every client's portal home page between two dates. Notices live as JSON
files in the firm's portal repo and are checked with `docketfern notice check <file>` before they are scheduled from
the dashboard (https://app.docketfern.com/portal/notices).

## Fields

| Field | Required | Notes |
|---|---|---|
| `id` | yes | Lower case letters, digits and dashes. |
| `type` | yes | `general` or `address-change`. |
| `banner.title` | yes | At most 60 characters. |
| `banner.body` | yes | At most 240 characters. |
| `show_from`, `show_until` | yes | `YYYY-MM-DD`, from before until. |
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
