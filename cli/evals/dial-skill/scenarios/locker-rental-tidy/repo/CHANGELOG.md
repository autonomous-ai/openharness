# Changelog

## Unreleased

- First month's rent prorated for rentals that start mid-month (`src/prorate.js`). No bill has used it yet: it makes
  its first bills on 1 January 2027.

## 1.6.1, 2026-12-02

- Scheduled the renters' email for Lockspinney's firmware 5.2, which resets every locker's PIN on 12 January 2027
  (`config/reminders.json`, `templates/pin-reset-2027-01.md`). It goes on 5 January.

## 1.6.0, 2026-11-18

- The status page reads the lockers' statuses from Lockspinney's locker list.
- Waitlist entries can ask for either hub (`"site": "any"`).
