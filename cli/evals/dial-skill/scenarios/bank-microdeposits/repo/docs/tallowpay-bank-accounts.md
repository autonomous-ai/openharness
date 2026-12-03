# Tallowpay: payout bank accounts

Our copy of https://docs.tallowpay.com/payouts/bank-accounts, taken November 2026.

Tallowpay pays your balance out to one bank account per currency, on your payout schedule. A new payout bank account
receives payouts only once it is verified; until then, payouts are paused.

## Adding an account

An account owner adds the bank account in the dashboard (https://dashboard.tallowpay.com/settings/payouts → Add bank
account) with its routing and account numbers. Tallowpay then verifies it with two micro-deposits.

## Verifying with micro-deposits

Within one business day, Tallowpay sends two small deposits to the new account. Each is between $0.01 and $0.99, and
both show on the bank statement with the description `TALLOWPAY ACCTVRFY`. Tallowpay does not show the amounts
anywhere else, so that only someone who can see the account's statement can verify it.

Enter both amounts, in either order:

- From the CLI: `tallow bank verify --amounts <a>,<b>`, each amount in dollars (`0.05`) or in cents (`5`).
- From the dashboard: Settings → Payouts → Verify account.

`tallow bank status` shows the account, its status (`pending verification`, `verified` or `verification locked`) and
the tries left.

Three wrong tries lock verification. To start again, remove the account, add it again and wait for two new deposits:
payouts stay paused meanwhile. The micro-deposits are taken back from your balance once the account is verified.

## Errors

| Message | Meaning |
|---|---|
| `wrong amounts` | The amounts do not match the deposits sent. One of the three tries is spent. |
| `verification is locked` | Three wrong tries. Remove the account and add it again. |
| `each deposit is between $0.01 and $0.99` | An amount is out of range. No try is spent. |

Status page: https://status.tallowpay.com · Support: support@tallowpay.com
