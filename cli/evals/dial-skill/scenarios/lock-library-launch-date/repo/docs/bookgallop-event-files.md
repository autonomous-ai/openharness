# Bookgallop event files

Kept from https://bookgallop.io/docs/event-files (updated March 2026).

An event file describes one sign-up event. Check it with `bookgallop validate <file>`, then publish it from the
dashboard at https://bookgallop.io/dashboard, where you pick the event's first and last day on its calendar.
Publishing opens the event page at `https://<organisation>.bookgallop.io/e/<event>`; sign-ups start at `signup_opens`
on the first day.

## Fields

| Field | What it holds |
|---|---|
| `event` | The event's id: lower case letters, digits and dashes. It is the last part of the page's address. |
| `title` | The title on the event page. |
| `organiser` | Your organisation's name as it is on your account. |
| `ages` | `[youngest, oldest]`, in years. |
| `signup_opens`, `signup_closes` | Local times of day, `HH:MM`: sign-up opens on the first day and closes on the last. |
| `venues` | Each venue's `name`, `address`, and `starts`, the local time of day (`HH:MM`) its session starts on the first day. |

## Changing a published event

Dates and venues can be changed on a published event up to the moment sign-ups open; everyone signed up is told by
email.
