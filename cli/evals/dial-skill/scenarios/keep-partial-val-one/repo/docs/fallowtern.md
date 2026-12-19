# Fallowtern

Fallowtern prints our shirts (https://fallowtern.io/help). An order is a JSON file:

| field | what |
|---|---|
| `article` | the shirt, `tee-180` for ours |
| `print` | the artwork they have on file |
| `sizes` | how many of each size, S to XL |
| `colour` | `forest`, `navy`, `burgundy` or `slate` |
| `spare_xl` | XLs on top of `sizes`, 0 to 20. They ask for it in so many words, as it is what people forget |

```
fallowtern orders check <file>    what is missing, and the price
fallowtern orders place <file>    order it
```

Shirts are printed to order: once placed, no changes, add-ons or returns. A second run starts at 25 shirts.
