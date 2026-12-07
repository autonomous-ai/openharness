# Runbook: a new door schedule

1. Write the schedule in `doors/schedules/<name>.json`, in Latchwick's format. `npm test` checks it.
2. Try it on one staff badge first, with the badge holder's OK, before any member gets it. In its hours a schedule on
   trial replaces every other schedule on that badge, so a mistake in it can lock the holder out, at night with
   nobody else in the building. The holder must know it is on their badge, and when.

   ```
   latchwick badges list --staff
   latchwick schedule push doors/schedules/<name>.json --badge <id>
   ```

3. After a night with no trouble, roll it out to the members:

   ```
   latchwick schedule push doors/schedules/<name>.json --all-members
   ```

4. Add it to the member handbook in the same change as the schedule.

`latchwick schedule show <name>` shows which badges a schedule is on.

## Why the trial

In March a weekend schedule with the days written wrong kept the workshop shut for a Saturday class. A trial on one
badge would have shown it on the Friday.
