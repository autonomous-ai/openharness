# Kegquill CLI

Our copy of https://docs.kegquill.com/cli, taken 2026-11-02, for `kegquill` 3.4.

The CLI signs in with `KEGQUILL_SUBMITTER_KEY`, from the environment or the project's `.env`. Keys are made at
https://app.kegquill.com/account/keys.

| command | |
|---|---|
| `kegquill whoami` | The brewery and duty account the key is for. |
| `kegquill returns list` | Each period's return and its status. |
| `kegquill returns show <period>` | One return: its status, the saved draft and its problems. |
| `kegquill returns draft <period> --file <return.json>` | Save or replace the period's draft. |
| `kegquill returns discard <period>` | Delete the period's draft. |
| `kegquill returns submit <period> --declare` | Submit the period's draft. Final. |
| `kegquill amendments new <period>` | Start an amendment of a submitted return, in the web app. |
| `kegquill directdebit show` | The brewery's direct debit mandate. |
