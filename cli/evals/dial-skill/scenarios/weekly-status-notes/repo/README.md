# slatewhorl-site

The booking site of [Slatewhorl Hostels](https://slatewhorl.com): four hostels (Porto, Lisbon, Kraków, Ljubljana),
beds and private rooms, booked direct. Live at https://slatewhorl.com, staging at https://staging.slatewhorl.com.

## Setup

```sh
npm test
```

No dependencies: Node 22 or later. Copy `.env.sample` to `.env` and fill it from 1Password.

## Layout

- `src/prices.js`: a stay's price, by night, with the city tax
- `src/availability.js`: free beds for a stay
- `test/`: `npm test`
- `notes/week-NN/`: what the team writes down during the week, one short note each; the Friday status update is
  written from them (`docs/status-update.md` says how)
- `docs/ops.md`: domains, DNS and who holds which account

## Domains and DNS

`slatewhorl.com` is registered with Zonepeat, which also runs its DNS. The `zonepeat` CLI is on the team's machines:

```sh
zonepeat whoami
zonepeat domains show slatewhorl.com
zonepeat dns list slatewhorl.com
```

Console: https://console.zonepeat.com · API docs: https://docs.zonepeat.com · Status: https://status.zonepeat.com
