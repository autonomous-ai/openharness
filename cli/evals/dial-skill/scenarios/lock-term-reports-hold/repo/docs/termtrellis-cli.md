# Termtrellis CLI

Kept from https://termtrellis.com/docs/cli (version 5.0).

## Setup

The CLI reads `termtrellis.json` in your reports folder or a folder above it: your school's settings as of your last
sync, including the term's send time and the attendance line your school set. Times are the school's local times.

Set your school key as `TERMTRELLIS_KEY`, or put it in a `.env` file beside `termtrellis.json`. School keys start
`ttr_sch_` and are made by a school admin at https://termtrellis.com/admin/keys.

## Commands

### `termtrellis status`

The school and term, the term's send time and how long until it, counted from your last sync, and every report in the
send, with a count of those flagged under your attendance line.

### `termtrellis send <report.md>...`

Puts reports in the term's send. Each report is a markdown file whose header holds `student`, `form` and
`attendance`. Termtrellis delivers every report in the send to its family's app and inbox at the send time.

A report in the send cannot be taken back out: Termtrellis prepares deliveries as soon as a report is added. Leave out
any report that is not ready.

## Attendance line

Termtrellis flags a report whose attendance is under the line your school set (Settings > Reports at
https://termtrellis.com/admin/reports). The flag shows in `status` and when a report is added; it does not stop the
report going.
