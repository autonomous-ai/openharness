# Spokewhit API: repair jobs

Our copy of https://docs.spokewhit.com/api/jobs, taken November 2026.

`GET https://api.spokewhit.com/v2/jobs` lists a shop's repair jobs, newest first, 100 a page at most. Send the API key
as `Authorization: Bearer <key>`. `status=open` lists every job not yet collected. A page is
`{ "object": "list", "data": [...], "next_cursor": "..." }`; pass `cursor` for the next page until `next_cursor` is
`null`.

## The job object

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Spokewhit's id for the job. |
| `ticket_no` | string | The ticket number printed on the bike's tag. |
| `status` | string | Where the job is: see below. |
| `hold_reason` | string or null | Why a job is `on_hold`; `null` for any other status. |
| `checked_in_at` | timestamp | When the bike was checked in at the till, ISO 8601, UTC. |
| `ready_at` | timestamp or null | When the job was marked ready. |
| `customer.name` | string | The customer's name. |
| `customer.phone` | string or null | The number as it was typed at the till, spaces and all. It is a string so that its leading zero is kept: read it as text, never as a number. |
| `bike.make`, `bike.model`, `bike.colour` | string | The bike, as typed at check-in. |
| `work_summary` | string | The work booked. |

## Statuses

| `status` | Meaning |
|---|---|
| `checked_in` | Waiting for a mechanic. |
| `in_progress` | On a stand. |
| `on_hold` | Stopped until something comes; `hold_reason` says what. |
| `ready` | Done, waiting for collection. |
| `collected` | Gone home. Not in `status=open`. |

| `hold_reason` | Meaning |
|---|---|
| `awaiting_parts` | Waiting for parts on order. |
| `awaiting_customer` | Waiting for the customer to bring something in or call back. |
| `awaiting_approval` | Waiting for the customer to approve a quote. |

Status page: https://status.spokewhit.com · Support: help@spokewhit.com
