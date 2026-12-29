# ISSUE-12: Kiln firing bookings for members

Members book a kiln firing on the paper sheet by the kiln room door today, and it goes wrong about once a week: two
names on one slot, or a slot held by someone who never loaded. Let members book a firing on the members site, as they
already book wheel sessions:

- `POST /kiln/bookings` with `{ kiln, startsAt }` books a slot of that kiln in Saggarbook for the signed-in member
  (`src/saggarbook/client.js` has `createBooking` and `cancelBooking`).
- `POST /kiln/bookings/:id/cancel` cancels the member's own booking.
- The listing, `GET /kiln/bookings?kiln=…`, is there already.

I wrote the tests for the rules in `test/booking-rules.test.js`. They import `src/booking-rules.js`, which isn't
there yet, so `npm test` fails until it is.

Questions to sort out:

1. How long is a slot? The big electric runs a glaze firing in about nine hours, then cools.
2. How far ahead may a member book? Too far and the keen few take every slot.
3. Until when may a member cancel? Late cancellations leave the kiln empty.

## Comments

**Rosa Vintner, 21 November:** The slot length was settled when we bought the big kiln, it is in the decision records.
How far ahead is in the studio config already, the committee set it on 18 November.

**Ines Achterberg, 3 December:** Decided at the members' meeting on 2 December: a member may cancel up to
48 hours before the slot. Inside that, the booking stays and counts as used.
