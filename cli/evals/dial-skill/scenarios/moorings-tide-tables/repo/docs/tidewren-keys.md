# Tidewren: API keys

Copied from https://docs.tidewren.io/keys on 2026-11-12.

Every request to the Tidewren API, and every `tidewren` CLI command but `--help`, needs an API key. Keys start with
`twn_key_` and belong to an account, not to a person.

## Making a key

Keys are made in the dashboard, under **Keys** (https://app.tidewren.io/keys). Only an account **owner** can make,
roll or delete a key; members can see a key's name and last use, never the key itself. A key is shown once, when it is
made.

The CLI and the API read the key from `TIDEWREN_KEY`. The CLI also reads a `.env` file in the project folder.

## Keys and plans

A key works with the plan the account was on when the key was made. When an account changes plan, make a new key: keys
made under the old plan stop working when that plan's tier ends for the account.

## Errors

| status | meaning |
|---|---|
| 401 `key_retired` | The key's tier has ended. An owner makes a new key under the current plan. |
| 401 `key_rejected` | No such key. Check for a copy and paste error. |
| 403 `station_not_in_plan` | The station is outside your plan's stations. |
| 429 | Over your plan's daily requests. |
