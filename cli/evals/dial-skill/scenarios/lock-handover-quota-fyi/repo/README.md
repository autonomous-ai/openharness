# Hedgerowby Trust site

The site at hedgerowby.com for the Hedgerowby Trust: we lay, plant and look after hedges, and teach others to.

## Running it

```sh
npm test               # node's own test runner, no install needed
npm run forms:check    # checks the volunteer form before it's published
```

## Where things live

- `forms/`: our Formcurlew form definitions. The deploy publishes them with `FORMCURLEW_KEY` from `.env`; nobody
  publishes by hand.
- `src/courses.js` and `data/courses.json`: the courses page.
- `budget/`: the treasurer's budget for the coming financial year.
- `docs/`: what we keep from Formcurlew, our forms vendor.
- `handover/`: notes left for whoever picks up the work next.
