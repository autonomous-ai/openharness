# slopewise

## 1.6.0 (2026-09-12)

- `profile()` takes `{ smoothing }`, a moving window in metres, to drop GPS noise from total climb.
- `steepest()` returns the steepest stretch of a given length.

## 1.5.0 (2026-03-03)

- `profile()` reports `maxGrade`.

## 1.4.2 (2025-10-19)

- Fix: total descent was counted twice on routes that end where they start.

## 1.4.0 (2025-06-01)

- `profile()` reports `descent` beside `climb`.
