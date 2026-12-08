# Ordering

## Collection

Cakes are collected from the shop between 9:00 and 17:00, Tuesday to Saturday. Customers pick the day and the time
when they order.

## Same-day orders

Same-day orders close at 12:00. A decorated cake needs four hours from the oven to the box, and the bakers finish at
16:00. Orderkestle still lets a customer order later, so the bake sheet marks those LATE and we ring the customer to
move them to the next day.

Set in `config/shop.json`. Pip and I agreed it on 4 December; before that the shop took them until it closed. (Rosa)

## Cancellations

A customer can cancel up to the day before. Orderkestle keeps the order with its status set to `cancelled`, and the
morning's export still has it.
