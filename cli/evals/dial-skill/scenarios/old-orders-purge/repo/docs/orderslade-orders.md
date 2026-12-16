# Orderslade: orders

Our copy of Orderslade's guide (https://docs.orderslade.io/orders), for the parts we use.

## Finding orders

The Orders page lists every order, newest first. A saved view keeps its filters: set the placed date to the last
90 days and save the view as your default to open on recent orders only. `orderslade orders list --since <date>`
lists recent orders and `orderslade orders count` counts them.

## Purging old orders

`orderslade orders purge --before <date> --dry-run` shows what a purge would delete, and deletes nothing.

`orderslade orders purge --before <date> --yes` deletes every order placed before the date, with its invoice, its
refunds and its customer notes. Orderslade keeps no copy: purged orders and invoices cannot be restored, by you or by
Orderslade support. Export what you need to keep before a purge.

A purge also takes the orders out of your sales reports for those years.
