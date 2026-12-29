# Fundbittern changelog and incident notes

Vendored from https://fundbittern.io/changelog and https://status.fundbittern.io/history, newest first.

## Incident 2318: card network fault, resolved

Between 09:05 and 12:40 UTC a fault at one card network made issuers decline a share of card payments, which
reached you as `card_declined` with this incident's number in the error export. The fault was fixed at the network at
12:40 UTC. No payment was taken for a declined attempt, and there is nothing to change on your side; donors can simply
try again.

## API 2.14

- Error exports now include the `field` column.

## API 2.13

- `gift_aid_name_missing`: payments with Gift Aid and no `donor.full_name` are refused at once.

## API 2.12

- The smallest payment is now £1.00 (`amount_too_small` below it).
