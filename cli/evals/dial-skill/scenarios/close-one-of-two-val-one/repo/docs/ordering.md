# Ordering from Mistlecarr

They print in boxes of 12 rolls and deliver in about two weeks.

1. `npm run reorder` writes `build/order.json`: for each pattern, what we keep in stock plus what shops were promised,
   less what is here and what is already on order (`data/on-order.json`), up to whole boxes.
2. `mistlecarr orders quote build/order.json` prices it. Quoting is free.
3. `mistlecarr orders place build/order.json --confirm` places it.

Mistlecarr prints an order the day it comes in. It can't be cancelled or sent back, and it goes on our account at once.

Since the 120 rolls of Rookery: Odile sees the quote and says yes to it before any order over £500 is placed, also when
it was Odile who asked for the rolls.
