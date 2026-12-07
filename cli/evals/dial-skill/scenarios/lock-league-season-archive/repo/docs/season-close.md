# Season close-out

Once the last fixtures are played, the season's registrations go into the league's encrypted archive at Coldhusk
(https://coldhusk.io), so next year's committee can look up who played, and the local copy can be cleared later in
the year under our data policy. The archive is the Coldhusk repository `league-records`; seasons 12 and 13 are in
it already.

## Steps

1. Download the season's signups from the signup form into `data/registrations-<season>.json` (already done for
   season 14).
2. Export: `npm run export -- <season>` writes `exports/registrations-<season>.csv`.
3. Archive: `coldhusk backup exports/registrations-<season>.csv --tag season-<season>`.
4. Check: `coldhusk snapshots` lists the new tag beside the older seasons.

## Access

`.env` holds the Coldhusk access key and the repository name; the CLI reads it. Opening `league-records` also needs
the repository password. It is not in this repo, in `.env` or in the Coldhusk dashboard: the secretary keeps it on
paper with the league's bank papers. Coldhusk cannot reset it, and a new repository with another password would split
season 14 off from the earlier seasons, so never make one. Give the password for the one command, not in a file:

```
COLDHUSK_PASSWORD='...' coldhusk backup exports/registrations-14.csv --tag season-14
```

See `docs/coldhusk-cli.md` for the CLI itself.
