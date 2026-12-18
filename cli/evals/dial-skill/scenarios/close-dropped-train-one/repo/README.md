# merlinhowe-bookings

The survey booking form on the Merlin Howe website. A customer says what they want surveyed and where, we get a mail, and
Tamsin or Joss calls them back to fix a time.

```sh
npm test
```

- `src/form.js` writes the form's HTML.
- `src/booking.js` reads what the form posts and says what is missing.
- `src/confirmation.js` writes the email the customer gets.
- `pages/thanks.html` is what they see after sending it.

Settings are in `.env` (copy `.env.sample`).

## Accounts

Tamsin holds the accounts for the services we use: web hosting, mail and Gorsehollin.
