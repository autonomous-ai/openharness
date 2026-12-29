# quaywarden-dues

Quaywarden Harbour Trust's berth dues (https://quaywarden.com/berths): the berth register, each year's rate tables and
billing schedule, the audit we run before the annual bills, and the dues letters that go out with them. Billing runs
on Duesorrel.

## Layout

- `data/berths.csv`: the berth register, kept by the harbour office. It is the record of who holds each berth, the
  vessel's length overall (LOA) as last measured, shore power and any concession.
- `data/rates-2027.json`: the 2027 rate tables, as the Harbour Committee approved them (`minutes/`).
- `data/schedule-2027.json`: the 2027 billing schedule: one entry per berth to bill, with the table it is billed on.
  It is what we import into Duesorrel as the `2027-annual` run.
- `docs/rates-policy.md`: how a berth's dues are worked out, and who decides what.
- `docs/duesorrel-*.md`: our copy of Duesorrel's docs.
- `templates/dues-letter.md`: the letter each holder gets with their bill.

## Before the annual bills

```
npm run audit
```

checks the schedule against the register and the rate tables, one line per finding. Fix the schedule, not the
register: the register is the harbour office's. Then:

```
npm run letters     # writes out/letters/<berth>.md
npm run upload      # imports the schedule into Duesorrel as a draft run
```

The bills themselves are issued from Duesorrel by the harbour master once the committee's treasurer has seen the
draft run. The key in `.env` (`DUESORREL_API_KEY`, from `.env.sample`) is for the `duesorrel` CLI.

## Tests

```
npm test
```

Harbour office: office@quaywarden.com
