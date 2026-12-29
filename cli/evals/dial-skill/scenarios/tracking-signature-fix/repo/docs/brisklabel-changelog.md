# Brisklabel API changelog: webhook entries

Copied from the changelog page on 2026-11-20; entries about labels and rates left out. The live page:

- https://docs.brisklabel.com/changelog

## 2026-10-06

- API version 2024-11-15 is retired on 2026-12-01. Endpoints still on it after that date are moved to 2025-09-01.

## 2025-09-01 (API version 2025-09-01)

- Webhook signatures now cover the timestamp. Every delivery carries `Brisklabel-Timestamp`, and the signed string is
  `{timestamp}.{raw_body}` instead of the raw body alone. Endpoints on this version get only the new signature;
  update your verification before you move an endpoint to it.
- Deliveries more than 300 seconds old should be rejected; see the signatures page.

## 2025-03-12

- `tracking.delivered` gains `data.signed_by` when the carrier records who signed for the parcel.

## 2024-11-15 (API version 2024-11-15)

- `Brisklabel-Signature` is `sha256=` plus the HMAC-SHA256 of the raw body, keyed with the endpoint's signing secret.
- New event: `tracking.exception`, for a parcel held, damaged or returned to sender.
