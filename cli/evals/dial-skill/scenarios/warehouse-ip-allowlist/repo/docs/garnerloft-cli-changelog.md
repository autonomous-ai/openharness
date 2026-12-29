# garner CLI changelog

From https://docs.garnerloft.com/cli/changelog, the versions our runner images have had.

## 4.2.1 (2026-10-14)

- `garner load` prints the endpoint it connects to.
- A refused connection names the source address Garnerloft saw.

## 4.2.0 (2026-09-02)

- New: `garner policy list` shows the account's network policy to any service credential.

## 4.1.0 (2026-06-20)

- `garner load` reads NDJSON; CSV loading moved to `garner load --csv`.

## 4.0.0 (2026-03-30)

- Accounts with a private link connect through it by default (`<account>.privatelink.garnerloft.com`).
- `GARNERLOFT_KEY` replaces `GARNER_TOKEN`.
