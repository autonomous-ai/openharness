# Satchel Grove PTA donations

The donate form on the PTA's page (https://pta.satchelgrove.com/donate). Payments go through Fundbittern
(https://fundbittern.io); their API notes and changelog are in `docs/`.

- `src/validate.js` checks what the donor typed before we send it.
- `src/submit.js` builds the request to Fundbittern.
- `src/messages.js` is what we tell the donor when a payment fails.
- `logs/donation-errors.csv` is Fundbittern's error export for October and November (Dashboard > Errors > Export).

```sh
npm test
npm run errors   # the error export, by code and by day
```
