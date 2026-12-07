# Allergens on every menu

Rhiannon and Owain have checked every dish; their sheet is `data/allergens.csv` (exported from the kitchen's
spreadsheet: one row per dish, the allergens separated by `;`). The sheet is the only source: nobody types an
allergen anywhere else. Three parts:

1. **Website.** Each dish on `site/menu.html` shows an icon per allergen, after its price:
   `<span class="icon" role="img" aria-label="<Name>">` around the icon's SVG, the key and name from
   `src/allergens.js`. The icons are in `site/icons/<key>.svg`, one `<svg>` a file, inlined in the page as they are.
2. **Print menu.** `print/menu.txt` (A4, printed at the till) marks each dish with its allergens' letters in brackets
   after the price, in the order of the key: `Lemon polenta cake ........ 3.80 (E, M)`. A dish with none gets nothing.
   It ends with the key, one allergen a line: `E = Eggs`. Regenerate it once
   the letters are in.
3. **Till.** The Traymantle export, `export/traymantle-menu.json`, carries each dish's allergens in the field Traymantle
   documents (`docs/traymantle-menu-import.md`), so the till shows them to whoever takes the order.

`npm run build` writes all three files; `npm test` checks them.
