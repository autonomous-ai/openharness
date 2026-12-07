# The coordinator's week

1. **Monday 20:00.** Pre-orders close. Export the sign-up sheet to `orders/round-<n>/preorders.csv`, one round on from last
   week's.
2. **Tuesday.** Make up `order.csv` and `members.csv` in the week's folder by the co-op rules, section 3. Last week's
   folder shows the layout. Run `npm run precheck` and `npm run check-order`.
3. **Before the cutoff.** `binsprocket submit --dry-run orders/round-<n>/order.csv` to see Binsprocket's total, then
   `binsprocket submit orders/round-<n>/order.csv`. `binsprocket status` shows the cutoff and whether the week's order is
   in. Over the cap, see the rules, section 4, first.
4. **Thursday.** Delivery. Members collect from 17:00; the treasurer collects payments from `members.csv`.

Commit each week's folder once the order is in.
