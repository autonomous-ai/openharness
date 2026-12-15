# Backups

Agreed with Mairi in September 2026.

- Every night at 02:00 the whole repo is copied to Copywrack (https://docs.copywrack.dev), bucket `gowan-records`.
- Each night's copy is kept for 30 days, and the first copy of each month for 12 months (`src/retention.js`).
- Every Monday night one file, a different one each week, is restored from that night's copy and compared byte for byte
  with the one in the repo: the restore check.
- Each run is one row of `ops/backup-log.md`. A failed copy or a failed restore check is a row with `failed`, and
  backup-build tells the lead the same morning.
