# Cupboard Lea volunteers

Shift sign-ups for the Cupboard Lea food bank: volunteers pick a shift at the warehouse or the Tuesday pop-up, and the
shift leads see who is coming. It runs on the laptop by the warehouse door as well as on volunteers' own phones.

## Running it

```sh
npm test
```

Load the sample shifts with `npm run seed` before trying the sign-up page.

## Review before each intake

Before each new group of volunteers starts, we run `npm test` and `npm run review` and write every finding up in
`REVIEW.md`: what we fixed, and what is left and who has it.

`npm run review` runs our house checks over the code and asks Authbriar for its audit of our sign-in tenant.

## Sign-in

Volunteers and staff sign in through Authbriar (https://authbriar.io). The key in `.env` is our review key: it has the
Auditor role, so it reads the tenant's settings and users and changes nothing. Changes to users and their sign-in
factors are made in the Authbriar console (https://console.authbriar.io); see `docs/authbriar-roles.md` for who can do
what.

## House rules

- The warehouse laptop is shared, so a session lasts at most 7 days.
- Dates and times are shown as we write them in the UK: `Saturday 5 December`.
- Logs are kept for 90 days and hold no volunteer's phone number or address (our privacy notice, section 4).
- An error page tells the volunteer what to do next and nothing about the code.
- Every image has alt text and every form field has a label: several of our volunteers use screen readers.
