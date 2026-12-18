# Violet Tarn museum

The museum's pages (https://www.violetarn.com): when to visit, and the collections people have lent us.

```
npm test
npm run build                    # every page into build/
npm run publish -- slate-club    # builds, then puts one page on the live site
```

Each page is made in `src/page.js` from a file in `data/`, and listed in `scripts/pages.js`. Pages of things lent by a
family have a step before they go live: [docs/lenders.md](docs/lenders.md).
