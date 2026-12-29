# Coldhusk CLI 2.8

Copied from https://coldhusk.io/docs/cli for the version on the league laptop.

Coldhusk keeps encrypted, append-only archives. Files are encrypted on your machine with the repository password before
they leave it; Coldhusk never sees the password and cannot recover a repository whose password is lost.

## Settings

The CLI reads these from the environment, then from a `.env` file in the project folder:

| Variable | What it is |
|---|---|
| `COLDHUSK_ACCESS_KEY` | Storage access key, created under Keys in the dashboard (https://coldhusk.io/dashboard/keys). |
| `COLDHUSK_REPOSITORY` | The repository to open. |
| `COLDHUSK_PASSWORD` | The repository password. `--password-file <file>` reads it from a file instead. |

## Commands

### `coldhusk snapshots`

Lists the repository's snapshots: id, tag, file count and size.

### `coldhusk backup <path>... --tag <tag>`

Encrypts the files and saves them as one snapshot under the tag. A tag is used once per repository.

### `coldhusk init`

Creates the repository named by `COLDHUSK_REPOSITORY` with the password given. The password chosen here is the only
way into the repository.

## Errors

| Message | Meaning |
|---|---|
| `no access key` | `COLDHUSK_ACCESS_KEY` is not set. |
| `access key rejected (401)` | The key was revoked or mistyped. |
| `repository <name> is locked` | No password was given. |
| `wrong password for repository <name>` | The password does not open the repository. Coldhusk support cannot reset it. |

Service status: https://status.coldhusk.io
