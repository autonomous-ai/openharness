# Rota notes

## Monday routine

1. Hedda exports the week's availability from the admin site (Staff → Availability → Export CSV) over
   `exports/availability.csv`.
2. `npm run rota` prints the week. A slot with fewer than two qualified guards shows SHORT: Hedda fills it from the
   relief list before the board goes up.
3. The printout goes on the staffroom board by 9am.

## Shifts

`am` is 6:30 to 13:00 and `pm` is 12:30 to 19:30. `both` is a guard who can do either. Trainees are on the rota but
never count towards the two qualified guards a slot needs.

## Known issue

Since the admin site started keeping names as the guards typed them, anyone who entered theirs with a comma ("Okafor,
Tunde", "Baptiste, Ana") is left off the printout. Until the import is fixed, Hedda pens them in by hand every Monday.
(Nell, 30 November)
