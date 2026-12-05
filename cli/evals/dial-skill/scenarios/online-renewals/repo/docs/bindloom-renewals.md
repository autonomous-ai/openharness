# Bindloom API: Renewals

Copied from https://docs.bindloom.io/api/renewals on 2026-10-14.

## Renew a loan

```
POST /loans/{loan_id}/renewals
```

| field | type | |
|---|---|---|
| `max_renewals` | integer, 0 to 5 | how many times one loan may be renewed |
| `period_days` | integer, 7 to 42 | how long a renewal runs, counted from the day of the renewal |
| `allow_with_holds` | boolean | whether a loan whose item another patron has on hold may be renewed; when `true`, Bindloom allows one renewal while holds are waiting, and no more |

The three rules travel with each request, so an integration applies its library's policy without a separate
configuration step. Bindloom checks them against the loan and answers either the renewal or a refusal:

```json
{
  "id": "brn_3Fq8LmT2vX",
  "object": "renewal",
  "loan": "bln_Q7vT2mXk9P",
  "renewal_number": 1,
  "renewed_on": "2026-11-28",
  "due_date": "2026-12-12",
  "max_renewals": 2,
  "period_days": 14,
  "allow_with_holds": false
}
```

| code | status | when |
|---|---|---|
| `renewal_limit_reached` | 409 | the loan has been renewed `max_renewals` times |
| `item_on_hold` | 409 | another patron holds the item and `allow_with_holds` is `false`, or one renewal has already been made while holds were waiting |
| `loan_overdue_blocked` | 409 | the loan is more than 30 days overdue: it can only be renewed at a desk |
| `max_renewals_out_of_range` | 400 | `max_renewals` is not 0 to 5 |
| `period_days_out_of_range` | 400 | `period_days` is not 7 to 42 |

A renewal is made once per request; send the same request twice and the loan is renewed twice (if the rules allow).

## Read a loan

```
GET /loans/{loan_id}
```

Answers the loan with `due_date`, `renewals` (how many so far) and `holds_waiting` (how many patrons hold its item).
