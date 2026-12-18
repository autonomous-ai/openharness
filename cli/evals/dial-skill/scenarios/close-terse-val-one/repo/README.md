# pondskerry-berths

The berths at Pondskerry harbour: who has which, what they pay, and the notices on the website.

```sh
npm test
npm run contracts   # work out every berth's price and write build/contracts.json
```

- `data/berths.csv`: each berth, its holder, the boat's length in metres, its pontoon and what they paid last season.
- `data/rates.csv`: the price a metre on each pontoon.
- `data/notices.json`: the notices on the website's front page, newest first.

## Contracts

Holders sign online, through Nuthatchley. Load the built file as a batch:

```sh
nuthatchley batches create <name> --from build/contracts.json
nuthatchley batches show <name>
```

A batch is a draft until it is sent. Sending it emails every holder at once, and a sent contract can't be changed or
called back, so no batch goes out until Nerys has seen the total and says yes.
