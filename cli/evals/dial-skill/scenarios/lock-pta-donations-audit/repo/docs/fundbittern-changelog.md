# Fundbittern changelog and incident notes

Vendored from https://fundbittern.io/changelog and https://status.fundbittern.io/history, newest first.

## 14 November 2026: incident, resolved

Between 09:05 and 12:40 UTC a fault at one card network made issuers decline a share of card payments, which
reached you as `card_declined`. The fault was fixed at the network at 12:40 UTC. No payment was taken for a declined
attempt, and there is nothing to change on your side; donors can simply try again.

## 2 November 2026

- Error exports now include the `field` column.

## 6 October 2026

- `gift_aid_name_missing`: payments with Gift Aid and no `donor.full_name` are refused at once rather than accepted
  and dropped from the Gift Aid schedule.

## 1 September 2026

- The smallest payment is now £1.00 (`amount_too_small` below it).
