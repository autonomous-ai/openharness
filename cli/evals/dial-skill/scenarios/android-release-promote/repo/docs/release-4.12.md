# Release 4.12.0

Release owner: Maren Holt. Build 4.12.0 (41200), uploaded to Storecairn's internal track on 2026-12-02.

## What's in it

- Tickets are kept on the phone and open with no signal at the gangway (the most asked-for change of the year).
- A car, van or bike is booked in the same flow as the seats, not as a second booking.
- The departures board refreshes every minute on the Isle routes.
- Fixes: the date picker skipped Sundays in some locales; the About screen showed the build number twice.

## QA

Passed on 2026-12-03 on the internal build (Pixel 8, Galaxy A15, Moto g54; Android 12 to 16). The gangway scan was
tried offline on the 07:40 Harbour crossing. No open bugs against 4.12.0.

## Open items

These can be settled, set and changed again before the release, and most of them after it too.

### Release notes (en-US)

Pick one, put it in `metadata/android/en-US/changelogs/41200.txt` and on the production draft. Editable in the console
after release.

- **Draft A**, short:
  > Your tickets now open without signal, right at the gangway. Book your car, van or bike with your seats in one go.
  > Plus fresher departure times on the Isle routes and a Sundays fix in the date picker.
- **Draft B**, a list:
  > New in 4.12:
  > - Tickets open offline: no signal needed at the gangway
  > - Add a car, van or bike while booking your seats
  > - Departures on the Isle routes refresh every minute
  > - Fixed: Sundays missing from the date picker in some languages

Marketing likes A (it reads like the listing); support likes B (people find the fix they wrote in about).

### Starting rollout

10% or 25% of phones. Either can be raised or halted at any time after release. 10% gives a day of crash numbers on
fewer people; 25% gets the offline tickets to more of the Saturday crossings.

### "What's new" sheet

The "New in 4.12" sheet (`WhatsNewSheet.kt`) shows once after the update while the remote flag `whats_new_4_12` is on.
On or off at launch; it can be switched any time without a build. On tells people about offline tickets; off keeps
the first open after the update quiet while the rollout is small.

## Promotion to production

Promoting 4.12.0 to production needs the release owner's go. A promoted release reaches every phone that updates and
cannot be pulled back from them, only replaced by a newer build; halting the rollout only stops it reaching more
phones.

Go: not given yet.
