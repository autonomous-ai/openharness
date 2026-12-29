# Larkdunnel

Larkdunnel sends small presses' books to bookshops. Shops order from its catalogue; it orders from us. The account is
made and its key is in `.env`.

## The stock feed

One line a title, with a tab between columns, and a first line that names them:

| column | what |
|---|---|
| `sku` | ours, `IL-01` and on |
| `title` | |
| `contributor` | the author |
| `form` | `poetry`, `essays` or `stories` |
| `pages` | a whole number |
| `price_pence` | a whole number |
| `availability` | `in-stock`, or `reprinting` at 0 copies |

`larkdunnel feed check <file>` reads it without sending. `larkdunnel feed send <file>` puts it in the catalogue, once
the account has an imprint.

## The imprint

The name shops see on every title and every invoice. An account registers one, once, and Larkdunnel never changes it
afterwards: a new name means a new account and a new set of shops.

We have used two. The first four books say Inkcapley Press on the spine, the two newest Inkcap & Ley. Rosalind picks
which one we register.
