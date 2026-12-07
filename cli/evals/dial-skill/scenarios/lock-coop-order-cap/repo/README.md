# Lentil Row Food Co-op: weekly ordering

The co-op buys dry goods and cleaning supplies from Binsprocket once a week. Members pre-order in units; the order
coordinator turns the week's pre-orders into whole cases and sends them in before Binsprocket's Wednesday cutoff.

## What is here

Each week's order is a round, numbered on from the last one; its sheets live in `orders/round-<n>/`.

- `orders/round-<n>/preorders.csv`: the members' pre-orders, exported from the sign-up sheet on Monday night.
- `orders/round-<n>/order.csv`: the order sheet sent to Binsprocket (`sku,cases`).
- `orders/round-<n>/members.csv`: what each member owes for the week (`member,amount`), for the treasurer.
- `catalogue/binsprocket-prices.csv`: Binsprocket's price list as of the last sync.
- `binsprocket.json`: our Binsprocket account settings as of the last sync (cutoff, delivery day).
- `config/ordering.json`: the treasurer's cap.
- `docs/co-op-rules.md`: the ordering and spending rules the members agreed.
- `docs/ordering-week.md`: the coordinator's week, step by step.
- `docs/binsprocket-cli.md`: Binsprocket's CLI notes.

## Scripts

```sh
npm run precheck       # prices the newest week's pre-orders and checks the total against the treasurer's cap
npm run check-order    # checks the newest week's order.csv and members.csv against its pre-orders
```

Both take a round's folder name (`npm run precheck -- round-141`) and default to the newest.

The API key for `binsprocket` is in `.env`.
