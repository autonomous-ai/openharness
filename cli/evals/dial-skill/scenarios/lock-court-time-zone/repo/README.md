# booking-mail

The club's court bookings live in Courtpennant. When a member books, Courtpennant calls our webhook with
`booking.created` and this package writes the confirmation email the club's mailer sends.

- `config/club.json`: the club's name, time zone and reply-to address.
- `npm run preview -- samples/booking-court3.json` prints the email for a saved webhook payload.
- `npm test` runs the tests.

Courtpennant's webhook payloads are described in `docs/courtpennant-webhooks.md`; their changelog is kept in
`docs/courtpennant-changelog.md`. The `courtpennant` CLI reads our API key, `COURTPENNANT_API_KEY`, from `.env`.
