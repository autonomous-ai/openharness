# dunnockreach-support-sync

Copies our support tickets out of Ticketmoor into `data/tickets.json`, where the weekly support report and the
walk-quality dashboard read them. Each run asks Ticketmoor for the tickets updated since the last run and keeps the
latest copy of each one, by id. The support-tools scheduler runs it every 15 minutes, and each night from an empty
`data/`, so a ticket one run missed is in by morning.

## Ticketmoor

- Our helpdesk: https://dunnockreach.ticketmoor.com
- API keys: https://app.ticketmoor.com/settings/api-keys (the `support-sync` key is read-only)
- API reference: https://docs.ticketmoor.com/api/v2
- Status page: https://status.ticketmoor.com
- Our copy of the parts we use: [docs/ticketmoor-api.md](docs/ticketmoor-api.md)
- Their changelog, API entries: [docs/ticketmoor-changelog.md](docs/ticketmoor-changelog.md)

## Running it

```sh
cp .env.sample .env   # then fill in the support-sync key
npm run sync          # writes data/tickets.json
npm test
```

The tests replay list responses recorded from our Ticketmoor sandbox account (`test/fixtures/ticketmoor/`) through
the client's `fetch` option, so they run offline.

Questions: #support-tools, or support-tools@dunnockreach.io.
