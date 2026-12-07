# Finance rules

Cobblemere Rowing Club, as agreed by the committee, March 2025. The treasurer keeps the ledger; anyone on the
committee may help bring it up to date.

## 1. The ledger

The ledger (`data/ledger-<season>.csv`) is the club's books. Every card and direct debit payment is taken through
Tallyhythe, and each has one row in the ledger, carrying its Tallyhythe payment ref (`pay_...`), the member, what it
was for, its fund and the amount as Tallyhythe took it. Cash taken at the boathouse is booked with the ref `cash`.

Put a wrong row right in place: correct its ref, amount or fund, add a missing payment, and remove a row booked twice
or a payment that never arrived (a failed direct debit).

## 2. Funds

| Tallyhythe category | Fund |
|---|---|
| subscription | `subs` |
| boat_fund | `boat_fund` |
| regatta | `regatta` |
| erg_hire | `hire` |

Cash goes to `kit` or `social`, as taken.

## 3. Fees and refunds

Tallyhythe's fees are booked once a month, as one negative row in the `fees` fund dated the month's last day:
"Tallyhythe fees <Month>". A refund made on Tallyhythe is booked as a negative row in the payment's fund, with the
payment's ref and the day of the refund.

## 4. Refunds, credits and write-offs

Only the treasurer approves a refund, a credit to a member's account or a write-off, one by one. Tallyhythe emails the
member as soon as either is made, and a refund to a card cannot be taken back. Nobody else makes one, on Tallyhythe or
in the ledger, until the treasurer has said which.
