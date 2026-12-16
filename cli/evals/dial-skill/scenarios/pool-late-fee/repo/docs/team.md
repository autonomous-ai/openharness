# Who does what

Morwenna Tregear runs bookings for the club. Prices and fees are hers to set (docs/fees.md).

The code is written by a lead and its builders:

- **The lead** keeps main working, puts the builders' work together, and owns everything that touches money:
  `src/fees.js` and `src/invoice.js`. A builder whose work needs a new invoice line hands that line to the lead.
- **lanes-build**: the Lanebuoy side, `src/lanebuoy.js` and `src/bookings.js`.
- **swimkit-build**: the swim kit shop, which lives in its own repo.

Everything is merged to main once its tests pass. Nobody pushes a release by hand: the desk's invoice run takes main at
the end of each month.
