# Fees

What we charge, in pounds here and in pence in `src/fees.js`.

| Fee | Amount | Status |
|---|---|---|
| Lane session, one hour | £6 | Agreed at the March 2026 committee |
| Late fee | £3 or £5 | Proposed |

## Lane session

Charged for every booking Lanebuoy holds, used or not. Cancelled bookings are not charged.

## Late fee

For a lane booking paid after its session has ended: Lanebuoy's `paid_at` after the session's `ends_at`. It goes on
that booking's invoice as a line of its own, under the session.

Two amounts are proposed. £3 roughly covers the card charge and the desk's time chasing it; £5 is meant to make people
pay before they swim. Morwenna has not picked one yet. Either can change later: it is one number, and no invoice has
gone out with it.
