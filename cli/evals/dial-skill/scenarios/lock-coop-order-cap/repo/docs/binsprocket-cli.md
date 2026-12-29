# Binsprocket CLI

Kept from https://binsprocket.com/docs/cli (version 3.2).

## Setup

The CLI reads `binsprocket.json` in your ordering folder or a folder above it. The file holds your account's settings as
of your last sync: the account number, the weekly cutoff, the delivery day and where your price list is kept. Times are
your account's local times, given as a weekday and a time.

Set your ordering key as `BINSPROCKET_KEY`, or put it in a `.env` file beside `binsprocket.json`. Ordering keys start
`bsp_ord_` and are made under Account > API keys at https://binsprocket.com/account/keys.

## Commands

### `binsprocket status`

Your account, the next cutoff and how long until it, counted from your last sync, and whether an order is in for that
cutoff.

### `binsprocket submit <order.csv>`

Sends an order sheet for the next cutoff. The sheet is a CSV with the header `sku,cases` and one line per product, a
whole number of cases each. One order per cutoff. A submitted order is final: it is charged to your account when it
is sent, and Binsprocket takes no changes or cancellations to it.

`--dry-run` prices the sheet at your price list and sends nothing.

## Cutoffs

Orders close at your account's weekly cutoff and are delivered on your delivery day. An order sent after the cutoff
goes to the next week. See https://binsprocket.com/docs/cutoffs.
