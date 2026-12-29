# Thistlequern Mill

A water mill and its shop (https://www.thistlequern.com). Open Wednesday to Friday, 10am to 4pm, and Saturday, 9am to 4pm.

```
npm test
npm run label -- white          # build/white.txt, the label as it will print
npm run order -- white 2000     # orders that many of a label from Wexcombrel
npm run stock                   # what is in the store
```

- `data/flours.json`: what we mill. `organic: true` puts the organic line on a flour's label.
- `data/stock.json`: kilos in the store, from the Friday count.
- What has to be signed before an organic label is printed: [docs/organic.md](docs/organic.md).
