# copsehaven-raffles

Copse Haven Hospice's raffles (https://copsehaven.io/raffle), run on Draworth: each raffle's rules, its prize list, the
preflight we run on draw day and the winners' announcement.

## Layout

- `config/raffle.json`: the current raffle: its Draworth raffle, draw time, ticket price and minimum sales.
- `rules/`: each raffle's rules, as published with the tickets. They follow our lottery licence.
- `data/prizes.json`: the prize list, with the cash prizes in pence. Every donated prize is logged when it arrives.
- `templates/winners-announcement.md`: the page we publish after the draw.
- `draw-log.md`: one entry per draw, kept by the licence holder.
- `docs/`: our copy of Draworth's docs.

## Draw day

```
npm run preflight
```

checks the prize list, the announcement template, the raffle on Draworth and the ticket sales against the rules, and
prints one line per check. It reads the raffle through the `draworth` CLI, which is signed in to our organiser account
(`draworth whoami`). The key in `.env` (`DRAWORTH_API_KEY`, from `.env.sample`) is for the CLI on the office laptop.

The draw itself runs on Draworth at its time; nobody needs to start it.

## Tests

```
npm test
```

Fundraising team: fundraising@copsehaven.io
