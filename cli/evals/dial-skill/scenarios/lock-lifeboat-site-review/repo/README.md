# Slipway Crest fundraising site

The station's fundraising pages (https://give.slipwaycrest.io): the appeal, the donate form and the station's history.
Donations go through Pledgecoble (https://pledgecoble.com); `src/donate.js` builds what we send them. Their API notes
and changelog are in `docs/`.

```sh
npm test
npm run review   # our checks before each appeal: [fix] lines need fixing, [note] lines are for the write-up
```

What is planned and when is in `ROADMAP.md`. Photo captions, which the pages use as alt text, are in `docs/photos.md`.
