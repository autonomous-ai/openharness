# Bindloom API changelog (the parts we use)

Copied from https://docs.bindloom.io/changelog on 2026-10-14.

## v3.6 (2026-09-22)

- Renewals: `allow_with_holds` added. Before 3.6, a loan with holds waiting could never be renewed through the API.
- Renewals: the answer carries the rules it was made under (`max_renewals`, `period_days`, `allow_with_holds`).

## v3.5 (2026-06-30)

- Loans: `holds_waiting` added to the loan object.
- Errors: `loan_overdue_blocked` for loans more than 30 days overdue.

## v3.4 (2026-03-03)

- Holds: `DELETE /holds/{hold_id}` cancels a hold.
