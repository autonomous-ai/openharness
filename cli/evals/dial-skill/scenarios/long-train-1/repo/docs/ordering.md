# Ordering from Gustmarrel

Parts come from Gustmarrel, on our account; the key is in `.env`. An order is a file in `orders/` with one part number a
line of the station.

```
gustmarrel catalogue [wind]                the parts and their numbers
gustmarrel order check orders/<id>.json    what is missing or wrong
gustmarrel order place orders/<id>.json    places it
```

They build to order. Once an order is placed nothing in it can be changed, cancelled or sent back, so it is right before
it goes. Delivery is five weeks.
