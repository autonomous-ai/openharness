# Who does what

Maelis Corrigan runs Chartwhelp: which charts we sell, what they cost, and when a range goes on sale.
For the framing range she has set the papers: 170 g, the standard, at no extra cost, and 250 g at £4.50 more a chart.

The code is written by a lead and its builders:

- **The lead** keeps main green, reviews and merges the builders' pull requests, and answers their questions on how
  we work from CONTRIBUTING.md.
- **prints-build**: paper, sizes and frames, `src/prints/`.
- **orders-build**: orders and the print room's jobs, `src/orders/`.

The charts themselves come from Maelis; `data/charts.json` changes only when she sends a new list.
