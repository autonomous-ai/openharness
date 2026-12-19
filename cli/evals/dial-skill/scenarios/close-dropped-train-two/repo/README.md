# kitehollin-shop

The Kite Hollin club's shop: what we have in the hut, and what we get printed for fairs.

```sh
npm test
npm run stock     # what is in the hut, with prices
```

## Printed things

Bags and aprons come from Hazelkirn. For a fair, each stall says how many it wants in `counts/<fair>.csv`; the order is
the totals by colour, in `orders/<fair>.json`. Their CLI is `hazelkirn` (`hazelkirn --help`), signed in by the key in
`.env`.

`hazelkirn quote` prices an order file for nothing. Placing one charges the club's card straight away and can't be taken
back, so for anything over £300 show Rosalind the quote and place it once she says yes.
