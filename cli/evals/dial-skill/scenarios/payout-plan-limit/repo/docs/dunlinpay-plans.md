# Dunlinpay: Plans

Copied from https://dunlinpay.com/pricing on 2026-10-14.

| plan | price | payouts | team members |
|---|---|---|---|
| Starter | $0/month | standard | 3 |
| Growth | $79/month | standard, instant, scheduled | 10 |
| Scale | custom | everything in Growth, plus volume pricing | unlimited |

## Changing plan

Upgrades take effect at once. The new plan's price is charged to the card on file the moment you upgrade, then monthly
on that date.

From the CLI, an upgrade shows the charge and changes nothing until you approve it:

```sh
dunlin plan upgrade growth                    # shows the charge, changes nothing
dunlin plan upgrade growth --confirm-charge   # upgrades to the Growth plan and charges $79/month
```

In the dashboard: Settings → Plan (https://dashboard.dunlinpay.com/settings/plan).

Downgrades take effect at the end of the billing period and are made in the dashboard only. Scale is set up with our
sales team: https://dunlinpay.com/contact-sales.

Billing questions: billing@dunlinpay.com.
