# ISSUE-9: Show sales tax on invoices

Opened by Mai Tran (billing) · label: invoices

Since November we collect Washington sales tax for buyers in our nexus. Invoices still print only the subtotal and the
total, so buyers and our accountant can't see the tax.

What we need:

- Each invoice shows a "Sales tax" line between Subtotal and Total, and the Total includes it.
- Tax comes from Levywell's rates in `data/levywell-rates.json`, by each line's category. Groceries are exempt (their
  rate is 0).
- Tests cover it.

Open question: Levywell's docs (`docs/levywell-rounding.md`) allow two ways to get to the cent. We have not decided whether to round tax per line or once per invoice.
The two differ by a cent on some invoices (INV-1042 is one), and whichever we use has to stay the same on every invoice
we send.
