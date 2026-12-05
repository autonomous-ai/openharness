# Flagsheaf: The CLI

Copied from https://docs.flagsheaf.com/cli on 2026-09-30.

The `flagsheaf` CLI changes flags from a terminal. It signs in with a server key, from `FLAGSHEAF_SERVER_KEY` in the
environment or the project's `.env`; a server key belongs to one project and one environment.

| command | what it does |
|---|---|
| `flagsheaf whoami` | the project and environment of the key |
| `flagsheaf flags list` | every flag, and who it is on for |
| `flagsheaf flags show <flag>` | one flag: its description, who it is on for, when it was made |
| `flagsheaf flags allow <flag> --account <id>` | switch a flag on for one account |
| `flagsheaf flags disallow <flag> --account <id>` | switch it off again for that account |
| `flagsheaf flags history <flag>` | every change to a flag, newest last |

A change reaches your service's sidecar within 30 seconds (see [the sidecar](https://docs.flagsheaf.com/sidecar)).
Every change is in the flag's history, with the key that made it.

Turning a flag on for everyone, and making or deleting a flag, are done in the dashboard
(https://app.flagsheaf.com), by a project admin.
