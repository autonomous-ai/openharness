# Choirlintel API: members, rehearsals, library

Our copy of https://docs.choirlintel.io/api, taken August 2026.

Every list is `GET https://api.choirlintel.io/v2/<list>` with the key as `Authorization: Bearer <key>`, and answers
`{ "object": "list", "data": [...], "next_cursor": "..." }`; pass `cursor` for the next page until `next_cursor` is
`null`.

## Members: `GET /v2/members`

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Choirlintel's id for the member. |
| `name` | string | The member's name. |
| `voice_part` | string | The part the member sings: see below. |
| `status` | string | `active`, `on_leave` or `lapsed`. Only `active` members sing in the coming term. |
| `joined_on` | date | When the member joined, `YYYY-MM-DD`. |

### Voice parts

A choir places each member in a section, and, where it splits the section, in its first or second part:

| `voice_part` | Section |
|---|---|
| `S1`, `S2`, `S` | Soprano |
| `A1`, `A2`, `A` | Alto |
| `T1`, `T2`, `T` | Tenor |
| `B1`, `B2`, `B` | Bass |

A plain `S`, `A`, `T` or `B` is a member placed in the section but not yet in a part of it. Choirlintel sends no other
codes.

## Rehearsals: `GET /v2/events?kind=rehearsal`

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Choirlintel's id for the event. |
| `kind` | string | `rehearsal` or `dress_rehearsal`. |
| `starts_at` | timestamp | When it starts, ISO 8601, in the venue's local time with its offset (`2026-12-08T19:30:00+00:00`). |
| `venue` | string | Where. |
| `pieces` | array | The library items to bring, by `id`. |
| `note` | string or null | A line from the conductor. |

Events come in order of `starts_at`, past ones of the term included.

## Library: `GET /v2/library`

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Choirlintel's id for the item. |
| `title` | string | The title as printed on the copy. |
| `composer` | string | The composer, as printed. |
| `voicing` | string | `SATB`, `SSA`, `TTBB` and so on. |
| `copies` | integer | How many copies the choir holds. |
