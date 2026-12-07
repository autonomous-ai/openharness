# Rehearsal rules for the January block

The director's rules for the last weeks before a show. The autumn blocks are planned the same way.

1. **The hall.** We rehearse in St Aldhelm's Hall on Tuesdays and Thursdays, 19:00 to 21:30, and on Sundays, 14:00 to
   17:00. The January block runs from Sunday 3 January to the last Sunday before the get-in, every one of those slots.
2. **Scenes.** Every scene is rehearsed at least twice in the hall during the block. The last Sunday before the get-in
   is a full run of the show.
3. **The venue.** The technical rehearsal is on the evening of the get-in day, 18:00 to 22:00, and the dress rehearsal
   on the evening before opening night, 19:00 to 22:00, both at the Millbrook Assembly Rooms, the whole cast called.
   The venue contract in `contracts/` fixes the get-in and the opening.
4. **Calls.** Call only the actors whose roles are in the scenes rehearsed; everyone for a full run, the tech and the
   dress.
5. **The plan.** `plan/rehearsals-jan-2027.csv`: `date,start,end,place,scenes`, one row per rehearsal in date order.
   `scenes` is the scene numbers separated by spaces, or `all`.
6. **Cast notes.** `plan/cast-calls.md`: a section `## <actor> (<role>)` per actor, in the cast list's order, listing
   each call as `- <date> <start> <place>`, in date order.

`npm run check` checks the plan and the cast notes against these rules.
