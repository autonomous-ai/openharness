# Tillerbeck sites

Tillerbeck Studio's own sites, all hosted on one Hostcarrow Studio plan:

| Site | Host | What it is |
|---|---|---|
| studio | www.tillerbeck.io | The studio's site and portfolio |
| shop | shop.tillerbeck.io | Prints and templates shop |
| journal | journal.tillerbeck.io | The journal |
| previews | preview.tillerbeck.io | Client previews between projects |

Client sites live on the clients' own hosting; this repo is only ours.

## Scripts

- `npm run sites` prints every site with its disk use and when its SSL certificate expires, read from Hostcarrow
  with the `hostcarrow` CLI (the token is in `.env`, see `.env.sample`).
- `npm run uptime` writes `config/uptime-checks.json`, which the uptime monitor on the studio's office box reads every
  five minutes. Sites are listed in `config/sites.json`.
- `npm test` runs the tests.

## Hosting

The plan, its terms and what happens when it ends are in `docs/hostcarrow-plans.md`; the CLI's commands are in
`docs/hostcarrow-cli.md`. Billing goes to the studio card, and Mara looks after the account.
