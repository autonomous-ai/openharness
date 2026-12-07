# Hostcarrow plans

Our copy of the parts of Hostcarrow's docs we need (https://docs.hostcarrow.com/plans), kept with the repo.

## The Studio plan

Up to 4 sites, 20 GB of disk, daily backups kept 30 days, free SSL certificates renewed by Hostcarrow.

| Term | Price | Billing |
|---|---|---|
| Monthly | £24.00 a month | Charged each month from the renewal date. Cancel any month; the plan runs to the end of the month paid for. |
| Annual | £240.00 a year | Charged once at renewal for the whole year. Refundable in full within 14 days of the charge, then not. |

Prices include VAT. Hostcarrow charges the card on file for the team, and emails the receipt to the team owner.

## When a plan ends

A plan renews at its end date only when auto-renew is on. With auto-renew off, the plan ends on its end date:

- the sites stay up for a grace period of 7 days, with a banner in the Hostcarrow dashboard;
- after the 7 days the sites are suspended (visitors see Hostcarrow's suspended page) until the plan is renewed;
- files, databases and backups are kept for 30 days after the end date, then deleted.

A plan can be renewed any time before or after its end date, on either term, with `hostcarrow plan renew` or from
the dashboard (https://app.hostcarrow.com/billing). A renewal starts the new term at the old end date, or today if
that has passed.

## Auto-renew

`hostcarrow plan auto-renew on --annual|--monthly` renews the plan by itself at its end date, on that term, charging
the card on file. `hostcarrow plan auto-renew off` stops it. Only the team owner gets the email when it changes.
