# spoolgarth-archive

The Spoolgarth Film Club's archive: members' home movies, lent to the club, scanned and kept in
Shelfmerle. The club's site is https://site.spoolgarth.dev. Who does what: [docs/team.md](docs/team.md).

## Uploading reels

```
npm run reels:check    # may the archive-sync key write to the archive's bucket?
npm run reels:upload   # on the scanner Mac, with SCANS_DIR set to the archive drive
```

`scripts/upload-reels.js` uploads each reel in `reels/manifest.json` to the bucket in `config/upload.json`, one
folder a reel (`src/keys.js`). Which bucket holds what, and who gives access: [docs/storage.md](docs/storage.md).
