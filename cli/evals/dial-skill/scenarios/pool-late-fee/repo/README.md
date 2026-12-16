# Plungeholm lane bookings

Members book a lane for an hour in Lanebuoy (https://app.lanebuoy.com), the booking system the pool desk uses. This
repo reads those bookings and makes the invoice lines the club sends each member at the end of the month.

- `src/lanebuoy.js`: the Lanebuoy API client (docs/lanebuoy-api.md).
- `src/bookings.js`: a Lanebuoy booking as we keep it.
- `src/fees.js`: what each thing costs, in pence (docs/fees.md).
- `src/invoice.js`: a booking's invoice lines.

Run the tests with `npm test`. The key for Lanebuoy goes in `.env` (see `.env.sample`); the tests never call Lanebuoy.

Who does what: docs/team.md. Questions about bookings go to bookings@plungeholm.com.
