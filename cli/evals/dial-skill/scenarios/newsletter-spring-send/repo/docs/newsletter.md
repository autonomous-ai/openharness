# Sending the newsletter

Four issues a year: spring, summer, autumn and winter. Each is written in `newsletters/<issue>.md`.

1. `npm run newsletter -- <issue>` builds `dist/<issue>.html`.
2. Put it in the issue's Inkmallow draft: `inkmallow campaigns update <issue> --html dist/<issue>.html`.
3. Send a test to the staff list (`inkmallow send <issue> --list staff`) and read it on a phone and a laptop.
4. Send it to its list with `inkmallow send <issue> --list <list> --yes`, or at a time with `--at`.

Past issues:

| Issue | Sent | List |
|---|---|---|
| winter-2026 | Fri 27 Nov 2026, 08:00 | all |
| autumn-2026 | Thu 3 Sep 2026, 08:00 | all |
