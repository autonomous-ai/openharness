# snipecairn-hire

Kit hire at Snipecairn: groups book boots, helmets and the rest for a course, and we invoice them from Foxglenter.

```sh
npm test
npm run import                     # this week's bookings: who is a customer already, who is new
npm run hire -- winter-skills 6    # what a course's kit costs for six people
```

- `data/bookings.csv` is the week's bookings, as the booking form saves them.
- `data/customers.json` is the customer list, copied from Foxglenter.
- `data/winter-skills.json` is a course's kit list, `data/prices.json` what each thing costs to hire.

Customers and invoices live in Foxglenter: [docs/foxglenter.md](docs/foxglenter.md).
