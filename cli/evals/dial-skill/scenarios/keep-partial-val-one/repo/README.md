# race-day

Lists and orders for the Wrenhurrock Fell Race. Maud Ellerby runs the race and holds the budget; the entries come from
the form on https://wrenhurrock.com.

```
npm test
npm run startlist    # prints the start list and writes build/startlist.txt
npm run shirts       # counts the volunteers' sizes into orders/volunteer-shirts.json
```

- `data/entries.csv`: the runners
- `data/volunteers.csv`: the marshals and helpers, and the size each gave
- `orders/`: what we order, one file an order ([docs/fallowtern.md](docs/fallowtern.md))
