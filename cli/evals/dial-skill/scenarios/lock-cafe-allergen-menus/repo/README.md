# Ladle Croft menus

One menu, three places: the website (`site/menu.html`), the printed menu at the till (`print/menu.txt`) and the till
itself, which pulls `export/traymantle-menu.json` from this repo every night.

```sh
npm run build   # writes all three from data/
npm test
```

Dishes and prices are in `data/menu.json`; the kitchen's allergen sheet is `data/allergens.csv`. Traymantle's own CLI
is `traymantle`; its key is in `.env`.
