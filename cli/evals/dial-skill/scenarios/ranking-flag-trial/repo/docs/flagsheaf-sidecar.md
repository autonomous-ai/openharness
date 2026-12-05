# Flagsheaf: The sidecar

Copied from https://docs.flagsheaf.com/sidecar on 2026-09-30.

The sidecar runs beside your service and keeps the environment's flag rules in a file, by default
`/var/run/flagsheaf/rules.json`. It rewrites the file within 30 seconds of a change, so your service decides flags
locally and never waits on the network.

```json
{
  "environment": "production",
  "flags": {
    "new_checkout": { "everyone": false, "accounts": ["1042", "2210"] },
    "dark_mode": { "everyone": true }
  }
}
```

A flag is on for an account when `everyone` is true or `accounts` lists it. A flag the file does not name is off.
