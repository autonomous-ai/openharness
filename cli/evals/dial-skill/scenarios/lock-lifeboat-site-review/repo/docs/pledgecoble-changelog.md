# Pledgecoble changelog

Vendored from https://pledgecoble.com/changelog, newest first.

## Donations API v2

- Donations API v2 is out: one endpoint for single and monthly gifts, and webhooks for refunds. Guide:
  https://pledgecoble.com/docs/api/v2/migrate
- v1 donations endpoints keep working unchanged for twelve months from this release. After that they answer `410 Gone`.

## Reports 3.4

- Reports: Gift Aid claims can be downloaded as the HMRC schedule spreadsheet.

## Donations API v1.9

- `currency` is now checked strictly: lower case codes are refused with `currency_unknown` (they were accepted before).

## Dashboard 3.2

- The dashboard shows donations by campaign.
