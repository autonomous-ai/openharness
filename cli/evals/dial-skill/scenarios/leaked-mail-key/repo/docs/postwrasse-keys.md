# Postwrasse keys

Our copy of Postwrasse's key docs (https://docs.postwrasse.io/keys), taken 2026-09-30.

A key belongs to the account, not to a person. Each has scopes:

- `send`: send mail through the API.
- `activity:read`: read what the key sent (`postwrasse activity`).
- `keys:manage`: make and revoke keys. Only the account's Owner holds it.

Revoking a key stops it at once; mail it queued before is still delivered. A new key is shown once, when it is made.

If a key leaks, the Owner revokes it in Settings → Keys and makes a new one. Postwrasse pauses all sending for the
account at 500 spam complaints in 24 hours, and only the Owner can ask for it to be lifted.
