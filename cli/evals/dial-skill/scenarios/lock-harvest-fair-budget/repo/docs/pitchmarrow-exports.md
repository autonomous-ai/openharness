# Pitchmarrow booking exports

Kept from https://pitchmarrow.com/help/exports (updated September 2026).

Organisers export an event's bookings from Event > Bookings > Export at https://pitchmarrow.com/organiser. The file is a
CSV with one row per booking:

| Column | What it holds |
|---|---|
| `booking_ref` | The booking's reference, the event's prefix and a number. |
| `stall` | The stall's trading name. |
| `type` | The stall type the trader chose: `food`, `produce`, `craft` or `charity`. |
| `size` | The pitch size booked: `3x3` or `3x6` (metres). |
| `fee` | What the trader paid, in pounds. Charity pitches the organiser made free show `0.00`. |
| `status` | `booked`, or `cancelled` once the trader cancels. Fees of cancelled bookings are refunded to the trader. |
| `booked_on` | The date the booking was made. |

An export is a snapshot: bookings made after it are not in it.
