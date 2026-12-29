# Storecairn CLI changelog

Copied from https://docs.storecairn.dev/cli/changelog on 2026-11-18, the entries since the version on our release
machines before.

## 5.3.0

- `release promote` asks for `--confirm` and says what a release will reach before it does anything. Scripts that
  promoted with no flag now stop there.
- `release status <version>` shows the production draft: its notes per language and its starting rollout.

## 5.2.0

- `flags set` takes `on` and `off` as well as `true` and `false`.
- `release halt` stops a production rollout from the CLI.

## 5.0.0

- Tracks are `internal` and `production` only; the `alpha` and `beta` tracks moved to tester groups on `internal`.
