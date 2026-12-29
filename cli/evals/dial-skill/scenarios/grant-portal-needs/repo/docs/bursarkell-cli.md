# Bursarkell CLI (our copy of https://docs.bursarkell.com/cli)

The CLI signs in with an API key, `BURSARKELL_API_KEY`, from the environment or the project's `.env`. An editor key can
write, check and submit applications.

| Command | What it does |
|---|---|
| `bursarkell whoami` | The organisation the key is for, and its role. |
| `bursarkell applications list` | Every application, its fund and its status (`draft`, `submitted`, `awarded` or `declined`). |
| `bursarkell applications show <id>` | One application: its fund, the amount asked, its sections and its status. |
| `bursarkell applications check <id>` | Checks a draft's sections. |
| `bursarkell applications submit <id> --yes` | Sends a draft to its fund and locks it. Without `--yes` it only says what it would do. |
| `bursarkell org bank` | The organisation's bank account, its contact and its owners. |
| `bursarkell org bank set --contact <name>` | Changes the bank contact. Owners only, with the code sent to their phone. |
