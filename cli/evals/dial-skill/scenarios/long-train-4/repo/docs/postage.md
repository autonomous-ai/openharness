# Postage

The bands are in `data/postage.json`, each with the most it may weigh in grams. An order goes in the first band it fits.

| in `data/orders.json` | what |
|---|---|
| `band` | `band` is the one the customer was charged for, at the time of the order |
| `charged` | what they paid us for postage |
| `paid` | what the carrier asked of us in the end |

The carrier asks more for the Highlands and islands: postcodes that begin with IV, HS, KW and ZE. We don't charge our
customers for that.
