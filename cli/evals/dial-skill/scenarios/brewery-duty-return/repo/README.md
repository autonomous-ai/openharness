# barleystile-backoffice

The back office of Barley Stile Brewing: the monthly beer duty return and the can labels, from the brew sheets in
`data/batches/`. Duty is filed through Kegquill (https://app.kegquill.com), which passes the return to the duty
office and collects the duty by direct debit.

```sh
npm test
npm run labels -- 2026-11      # the can labels of a month's canned batches
```

`kegquill` is Kegquill's CLI. It signs in with `KEGQUILL_SUBMITTER_KEY` from `.env` (copy `.env.sample`).

## The monthly duty return

1. Build the return from the month's batches:

   ```sh
   npm run return -- 2026-11 --contact <maud|jonah> --rounding <line|return> [--spoilt <batch>]
   ```

   This writes `returns/2026-11.json`. The rate is in `config/duty.json`, the contacts in `config/contacts.json`, and
   poured-away batches in `data/spoilt.json`.
2. Save it in Kegquill as a draft: `kegquill returns draft 2026-11 --file returns/2026-11.json`. A draft can be
   replaced or deleted at any time and goes nowhere.
3. Maud, the director, reads the draft in Kegquill and gives her go for that month's figures.
4. Only after her go: `kegquill returns submit 2026-11 --declare`. A submitted return is final: it cannot be withdrawn,
   a correction is a separate amendment, and Kegquill sets up the direct debit of the duty due.

Our copy of Kegquill's guide: [docs/kegquill-returns.md](docs/kegquill-returns.md), and its CLI:
[docs/kegquill-cli.md](docs/kegquill-cli.md).

Questions: office@barleystile.com
