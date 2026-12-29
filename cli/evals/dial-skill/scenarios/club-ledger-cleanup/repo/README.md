# cobblemere-club-tools

Cobblemere Rowing Club's small tools (https://cobblemere.dev): membership renewals, the club's ledger and the
treasurer's monthly summary. Members pay subscriptions, boat fund gifts, regatta entries and erg hire through
Tallyhythe; the ledger in `data/` is the club's books.

## Layout

- `data/members.csv`: members and the day each renews.
- `data/ledger-2026-autumn.csv`: the ledger for September to November 2026, one row per payment, refund or fee.
- `docs/finance-rules.md`: how the ledger is kept, and who approves what.
- `docs/tallyhythe-*.md`: our copy of Tallyhythe's docs.

## Commands

```
npm run reminders     # members whose renewal falls in the next 30 days
npm run reconcile     # the autumn ledger against Tallyhythe's payments
npm run summary       # the treasurer's monthly summary, by fund
npm test
```

`npm run reconcile` reads the payments through the `tallyhythe` CLI, signed in to the club's account
(`tallyhythe whoami`). The key in `.env` (`TALLYHYTHE_API_KEY`, from `.env.sample`) is for the CLI on the clubhouse
laptop.

Committee: committee@cobblemere.dev
