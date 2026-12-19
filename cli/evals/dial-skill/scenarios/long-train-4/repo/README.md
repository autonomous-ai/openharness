# Foliohaugh

Cloth, paper, leather, thread and tools for people who bind books, from a shop in Haugh Street and by post
(https://www.foliohaugh.com). This holds what we sell, the shop's pages, the guides and the till's price list.

```
npm test
npm run pages                # build/: the shop's pages
npm run guides               # reads the guides for links that go nowhere
npm run counts               # takes the bench counts from inbox/counts into the stock
npm run prices               # every price against what it cost us
npm run till                 # build/till.json: the till's price list
npm run till:send            # the same, and sends it to the till (docs/till.md)
npm run reorder              # the stock, next to when we reorder and what a full shelf is
npm run postage -- <grams>   # what we charge for a parcel of that weight
npm run suppliers            # who we buy from
```

- `data`: what we sell, a file a kind. Prices: [docs/prices.md](docs/prices.md).
- `guides`: how-to's for the website. How we write them: [docs/style.md](docs/style.md).
- Postage and orders: [docs/postage.md](docs/postage.md).
