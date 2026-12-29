# ruddymarsh-counts

The bird counts at Ruddymarsh Reserve: what the volunteers saw, from which hide.

```sh
npm test
npm run sheet     # the blank sheet a volunteer takes round, a line a hide
npm run backup    # copy data/ to the office NAS
```

`data/counts.csv` is every count so far, `data/hides.json` the hides and `data/volunteers.csv` who counts.

## Backup

The office laptop runs `npm run backup` every night at two. `config/backup.json` says where the copies go; the NAS is
mounted at `nas/`.

What we pay for and who decides about it: [docs/accounts.md](docs/accounts.md).
