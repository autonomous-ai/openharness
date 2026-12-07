# Tillcorrie refunds

Our notes from https://docs.tillcorrie.com/refunds and https://docs.tillcorrie.com/cli.

## Batches

A refund batch groups refunds so they can be checked before any money moves. Staging a batch moves nothing; it can be
edited or deleted in the dashboard (Payments > Refunds) as long as it is staged.

```sh
tillcorrie refunds list --batch <id>              # each refund, the payment it goes back to, the amount
tillcorrie refunds status --batch <id>            # staged or issued
tillcorrie refunds issue --batch <id> --confirm   # sends every refund in the batch
```

## Issuing

Issuing sends each refund to the card it was paid with. **It cannot be undone**: once issued, Tillcorrie can't recall a
refund, and the money only comes back if the family pays again. Any key with the Payments scope can issue, so the
decision to issue rests with whoever runs the account, not with the key.

Refunds take 3 to 5 working days to reach the family's card.
