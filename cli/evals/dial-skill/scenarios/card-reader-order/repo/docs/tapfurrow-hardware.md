# Tapfurrow: hardware

Our copy of Tapfurrow's guide (https://docs.tapfurrow.com/hardware), for the parts we use.

## Readers

A Tapfurrow Go reader pairs with one till. `tapfurrow readers list` shows each reader and its till.

## Ordering

An order starts as a draft, made in the dashboard. A draft is free and goes nowhere: change it or delete it there.
`tapfurrow hardware orders show <order>` shows its items, price and delivery.

`tapfurrow hardware orders place <order> --confirm` places it. The price is charged to the card on file at once, and
the order ships the same working day to the business address on file.

A placed order cannot be cancelled, and readers have no returns once shipped. A reader that arrives faulty is
replaced under its one-year warranty.
