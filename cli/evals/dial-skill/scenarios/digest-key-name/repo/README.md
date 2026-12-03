# Osierknoll weekly digest

The Monday email that goes to everyone at Osierknoll: each team's updates from the week before, sent through
[Mailquay](https://mailquay.io) to the `team-weekly` list.

## Setup

Node 20.6 or later; there is nothing to install.

1. Copy `.env.sample` to `.env`.
2. Put the team's Mailquay API key in `MAILQUAY_API_KEY`. The key is in the Platform vault under "Mailquay digest"; an
   account admin can make a new one in the Mailquay dashboard (Settings → API keys) if it is ever revoked.

`.env` stays out of git.

## Commands

| command | what it does |
|---|---|
| `npm run digest:preview` | prints this week's digest and the Mailquay request that would send it; sends nothing |
| `npm run digest:send` | sends the digest to the list (the Monday job runs it) |
| `npm test` | the unit tests |

Updates for the week go in `data/updates.json`, one entry per update, with its team.

## Settings

| name | what |
|---|---|
| `MAILQUAY_API_KEY` | the Mailquay API key, `mqy_key_…` |
| `DIGEST_FROM` | the sender, `Osierknoll Weekly <weekly@osierknoll.dev>` |
| `DIGEST_LIST` | the Mailquay list the digest goes to |

All of them are read in `src/config.js`.

Mailquay's own docs for what we use are in `docs/`.
