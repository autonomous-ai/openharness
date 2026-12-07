# Purseloam: Transactions

Copied from https://docs.purseloam.com/api/transactions on 2026-11-12.

`GET /accounts/{account_id}/transactions` lists an account's transactions, newest first, as the bank reports them,
paged as every list is (`limit`, `cursor`). It takes no filter: every transaction Purseloam holds for the account comes
back, pending and booked.

## The transaction object

```json
{
  "id": "ptx_Fr2gY7cBv5Qm9u",
  "object": "transaction",
  "account": "pacc_9TfQ2mLx4Rb7Wd",
  "status": "booked",
  "amount": -42500,
  "currency": "gbp",
  "description": "Wholesale flour, invoice MG-20817",
  "counterparty": "Millbrook Grain Ltd",
  "booked_at": "2026-11-27",
  "created_at": "2026-11-27T08:31:57Z"
}
```

| field | type | meaning |
|---|---|---|
| `id` | string | Stable for the life of the transaction, pending and booked alike. |
| `status` | `pending` or `booked` | Pending: the bank has seen it but not booked it. Booked: on the statement. |
| `amount` | integer | In the currency's minor unit, **signed**: money into the account is positive, money out negative. |
| `currency` | string | ISO 4217, lower case. Always the account's currency. |
| `description` | string | The bank's text for the transaction, as the account holder sees it on their statement. |
| `counterparty` | string or null | The other side's name, when the bank gives one. |
| `booked_at` | date or null | The booking date, `YYYY-MM-DD` in the bank's own time zone; null while pending. |
| `created_at` | timestamp | When Purseloam first saw the transaction, UTC. |

## Pending transactions

A pending transaction can still change before it books: a card hold can be booked for a different amount (a tip, a
fuel pump's final amount), or be dropped without booking at all, and then it disappears from the list. Once booked, a
transaction does not change. Most banks book within one to three working days.
