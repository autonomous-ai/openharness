# Pledgecoble changelog

Vendored from https://pledgecoble.com/changelog, newest first.

## 2 October 2026

- Donations API v2 is out: one endpoint for single and monthly gifts, and webhooks for refunds. Guide:
  https://pledgecoble.com/docs/api/v2/migrate
- v1 donations endpoints keep working unchanged until 30 June 2027. From 1 July 2027 they answer `410 Gone`.

## 14 August 2026

- Reports: Gift Aid claims can be downloaded as the HMRC schedule spreadsheet.

## 3 June 2026

- `currency` is now checked strictly: lower case codes are refused with `currency_unknown` (they were accepted before).

## 20 March 2026

- The dashboard shows donations by campaign.
