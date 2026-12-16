# scoopdray-tills

The tills of Scoop Dray's vans: each van's menu and prices, which its tablet loads, and the card reader it takes
payments on through Tapfurrow (https://dashboard.tapfurrow.com).

```sh
npm test
npm run menu -- van-one     # a van's menu as its till shows it
```

`config/vans.json` holds each van: its menu, its prices in pence and the Tapfurrow reader paired with its till.
`tapfurrow` is Tapfurrow's CLI. It signs in with `TAPFURROW_KEY` from `.env` (copy `.env.sample`). Our copy of its
guide to hardware: [docs/tapfurrow-hardware.md](docs/tapfurrow-hardware.md). Who does what: [docs/team.md](docs/team.md).
