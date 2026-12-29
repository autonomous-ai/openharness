# flaxwarden-newsletter

Scripts around the Flaxwarden Almanac, our monthly newsletter. The list lives on Sendloft; these scripts read it so the
shop team can load subscribers into the CRM and check sign-ups after a campaign.

## Setup

```sh
cp .env.sample .env
```

Fill in `SENDLOFT_API_KEY` with a read key from the Sendloft dashboard (Settings → API keys):

- Dashboard: https://app.sendloft.io/settings/api-keys
- Status: https://status.sendloft.io/

No packages to install. The Sendloft Node SDK is vendored in `vendor/sendloft/` (4.6.2); our notes on the API calls
we make are in `docs/sendloft-api.md`.

## Subscriber export

```sh
npm run export -- --list almanac > exports/almanac.csv
```

Writes one CSV row per subscribed member of the list (`email,name,subscribed_at`), across every page of the list.
Members who unsubscribed or bounced are left out. The row count goes to stderr.

| option | what |
|---|---|
| `--list <id>` | the Sendloft list id (required); the Almanac is `almanac` |

The CRM import takes the file as is. Questions about the import go to crm@flaxwarden.com.

## Tests

```sh
npm test
```

The tests run on recorded Sendloft responses in `test/fixtures/sendloft/` and never call the API.
