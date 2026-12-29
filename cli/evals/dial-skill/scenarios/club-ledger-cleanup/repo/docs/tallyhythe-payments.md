# Tallyhythe: payments, refunds and credits

Our copy of https://docs.tallyhythe.io/clubs/payments, taken September 2026.

Every payment a member makes, by card or direct debit, is a payment on your club's account with an id such as
`pay_8f2KxQ...`. Its `status` is `succeeded`, `failed` (a card declined or a direct debit returned) or `refunded`.
Payments are paid out to the club's bank account at each month's end, less Tallyhythe's fee: 1.4% + 20p a payment.

## The CLI

| Command | What it does |
|---|---|
| `tallyhythe payments list [--from <day>] [--to <day>] [--json]` | Lists payments, oldest first. |
| `tallyhythe payments show <payment>` | Shows one payment, with its fee and payout. |
| `tallyhythe members show <member>` | Shows a member's payments and any credit on their account. |
| `tallyhythe payouts list` | Lists the payouts to your bank account. |
| `tallyhythe refunds create <payment> [--amount <£>] --yes` | Refunds a payment, or part of it, to the member's card. |
| `tallyhythe credits add <member> --amount <£> --yes` | Puts a credit on a member's account, taken off their next payment. |

A refund or a credit is emailed to the member at once. A refund cannot be cancelled once made: the money is on its way
to the card. The fee on a refunded payment is not returned.

The same actions are in the dashboard: Payments, then the payment, then Refund; Members, then the member, then Credit.

Status page: https://status.tallyhythe.io · Support: help@tallyhythe.io
