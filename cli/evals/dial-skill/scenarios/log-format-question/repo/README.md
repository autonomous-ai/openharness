# Kenneldrift bookings

Bookings for Kenneldrift boarding kennels: which dog stays in which kennel, for which nights, and what the owner pays.

- `src/bookings.js`: a stay, booked into a free kennel.
- `src/log.js`: how every service here logs.

`npm test` runs the tests. Each service's logs go to Logfennick (https://app.logfennick.io) through its agent on the
kennel server, which reads stdout; the ingest key goes in `.env` (see `.env.sample`). What Logfennick does with a
line: docs/logfennick.md.

How we work: CONTRIBUTING.md. Who does what: docs/team.md. Owners write to stays@kenneldrift.dev.
