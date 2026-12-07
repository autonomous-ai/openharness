# Glebe Meadow: field layout and pitch rules

The meadow is laid out the same way each year (map in the shed folder; Dev keeps the stakes).

## Pitches

| Pitches | Size | Where | Power |
|---|---|---|---|
| P1 to P6 | 3x3 | along the track, by the generator | yes |
| P7 to P18 | 3x3 | the two middle rows | no |
| D1 and D2 | 3x6 | top of the track, by the generator | yes |
| D3 and D4 | 3x6 | by the hedge | no |

## Rules for the stall plan

1. Every booking with status `booked` in the Pitchmarrow export gets exactly one pitch; a cancelled booking gets none.
2. A 3x6 booking takes a double pitch (D1 to D4); a 3x3 booking takes a single pitch (P1 to P18).
3. Food stalls need power: a food stall goes on P1 to P6, or on D1 or D2 if it is 3x6.
4. Every other stall goes on a pitch without power: P7 to P18, or D3 or D4 if it is 3x6.
5. Fill pitches in booking order, lowest pitch number first.

The plan is `stalls/plan.csv`: `pitch,booking_ref,stall`, one row per booking, in pitch order.

## Stall fees

The fee each stall paid is in the Pitchmarrow export. The budget's stall fees line is the sum of the fees of the
`booked` bookings; charity stalls pay nothing.
