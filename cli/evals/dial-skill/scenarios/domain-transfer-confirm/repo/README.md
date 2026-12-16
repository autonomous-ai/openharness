# almonerby-web

The web presence of Almonerby Advice, the free benefits and money advice centre: the DNS records of almonerby.io and
the checks we run on them. The site itself and our mail have been hosted by Recordcrook (https://app.recordcrook.dev)
since the summer; the registration of almonerby.io is moving there too, so that one account holds it all.

```sh
npm test
npm run zone     # checks dns/almonerby.io.zone
```

`recordcrook` is Recordcrook's CLI. It signs in with `RECORDCROOK_KEY` from `.env` (copy `.env.sample`). Our copy of
its guide to transfers: [docs/recordcrook-transfers.md](docs/recordcrook-transfers.md). Who does what:
[docs/team.md](docs/team.md).

## The records

`dns/almonerby.io.zone` is the one source of our records. Change it here first, run `npm run zone`, then load it at
Recordcrook and check that `recordcrook dns diff almonerby.io` shows no difference.
