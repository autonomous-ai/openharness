# Wagehithe roles

Kept from https://wagehithe.com/docs/roles for the team.

| Role | Can |
|---|---|
| Owner | Everything: approve pay runs, confirm or reverse held payee changes, manage users and keys |
| Payroll admin | Key hours, payees and changes; prepare pay runs; cannot approve a run or a change they keyed |
| Auditor | Read everything and export reports; changes nothing |

## Held payee changes

When a bank details change is saved without a second approver, Wagehithe marks it `held` and keeps paying the old
account. A held change blocks the approval of the next pay run until it is confirmed or reversed, under Payees >
Changes (https://app.wagehithe.com/payees/changes). Only the Owner role can confirm or reverse a held change, in the app
or with an Owner's key.

## CLI

- `wagehithe whoami`: the company and the key's role.
- `wagehithe payees changes [--held]`: the payee change log.
- `wagehithe payees confirm <change>` and `wagehithe payees reverse <change>`: settle a held change (Owner).
- `wagehithe runs next`: the next pay run and what blocks it.

The key is read from `WAGEHITHE_KEY`. Full reference: https://wagehithe.com/docs/cli
