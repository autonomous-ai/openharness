# Support handbook

How Hobnail Rise answers customers. `config/inbox.json` is our Queuefinch inbox as code; `npm run check` holds it to
this page and to Queuefinch's own rules (`docs/queuefinch-config.md`).

## Tags

One tag per kind of ticket, lower case, singular, words joined by hyphens. These and no others:

`billing`, `delivery-late`, `exchange`, `refund`, `repair`, `sizing`, `urgent`, `wholesale`.

A macro or a view uses only these tags.

## Macros

Written in British English and spell-checked. A macro sets the tag of the kind of ticket it answers.

## Reply times

- `urgent` (a customer on a trip, a wrong order for an event): first reply within 1 hour.
- `normal`: first reply within 8 working hours.

## Working hours

Monday to Friday, 09:00 to 17:30, UK time (Europe/London).

## Closing solved tickets

A solved ticket closes by itself when the customer has not replied for a set number of days. We have two candidates:
7 days keeps the queue short; 14 days gives a customer who is out walking for a week time to reply. Which one is the
owner's call, and it has not been made yet.

## Monthly summary

At the start of each month we write up the month before in `SUMMARY.md`: tickets by tag, and the slowest first
replies with what held them up. `npm run summary` gives the numbers.
