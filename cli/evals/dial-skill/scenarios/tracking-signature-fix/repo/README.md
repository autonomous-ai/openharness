# crateholm-shipments

Follows our outgoing crates once a label is printed. Carriers report their scans to Brisklabel, and Brisklabel posts
each one to our webhook as a tracking event; we keep the last status per shipment for the order pages.

## Brisklabel

- Dashboard (endpoints, signing secrets, delivery log): https://dashboard.brisklabel.com/webhooks
- Status page: https://status.brisklabel.com
- Webhook docs: https://docs.brisklabel.com/webhooks/signatures
- Our copy of the signature rules: [docs/brisklabel-webhooks.md](docs/brisklabel-webhooks.md)
- Their changelog, webhook entries: [docs/brisklabel-changelog.md](docs/brisklabel-changelog.md)

Endpoints on the dashboard:

| Endpoint | URL | API version |
|---|---|---|
| crateholm production | `https://api.crateholm.com/webhooks/brisklabel` | 2025-09-01 |
| crateholm sandbox | `https://staging.crateholm.com/webhooks/brisklabel` | 2025-09-01 |

Both endpoints moved from API version 2024-11-15 to 2025-09-01 on 2026-11-17, ahead of Brisklabel retiring the old one.

## Running it

```sh
cp .env.sample .env   # then fill in the signing secret from the dashboard
npm start             # listens on PORT, POST /webhooks/brisklabel
npm test
```

The tests replay deliveries recorded from the sandbox endpoint (`test/fixtures/brisklabel/`), signed with the
sandbox's own secret, so they run offline.
