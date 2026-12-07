# Tallyroost: importing ticket holders from CSV

Kept from https://help.tallyroost.io/imports/csv-format.

## File

- UTF-8, with or without a byte order mark.
- The first line is the header. Column names are matched without regard to case; their order is free.
- Fields are separated by commas. Lines end with LF or CRLF.

## Quoting

Tallyroost reads CSV as RFC 4180 describes it:

- A field that holds a comma, a double quote, a carriage return or a line feed must be enclosed in double quotes.
  `Okafor, Ade` is written `"Okafor, Ade"`.
- Inside a quoted field, each double quote is written twice. `Margaret "Peggy" Lowe` is written
  `"Margaret ""Peggy"" Lowe"`.
- Any other field may be quoted or not; both read the same. Apostrophes need nothing.
- A line break inside a quoted field is kept in the field, as in a note.

A field with an unquoted comma shifts every field after it one column to the right. The import reads the shifted
values as they stand, so a surname can land in the seat column; `tallyroost import check <file>` finds such lines
before you upload.

## Columns for an event import

| Column     | Required | Meaning                                                  |
|------------|----------|----------------------------------------------------------|
| `name`     | yes      | As printed on the ticket                                 |
| `seat`     | yes      | Seat label from the event's seating plan                 |
| `tier`     | yes      | One of the event's price tiers                           |
| `paid_gbp` | yes      | Amount paid, `0.00` for a free seat                      |
| `notes`    | no       | Shown to the front-of-house team on the door list        |

Upload with `tallyroost import upload <file> --event <event code>`. An upload replaces the event's earlier import.
