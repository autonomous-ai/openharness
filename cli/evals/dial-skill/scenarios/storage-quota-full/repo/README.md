# Trig Whitton route library

Members of the Trig Whitton Walkers upload the GPX route of each walk and its photos at https://routes.trigwhitton.dev;
the walk reports link to them. Uploads go to the club's Diskmoraine bucket, `trig-uploads`, under `routes/` and
`photos/<year>/` (`src/keys.js`).

## Setup

Copy `.env.sample` to `.env` and put in the club's Diskmoraine key (`club-site`).

## Commands

```sh
npm test               # the upload keys' own tests
diskmoraine usage      # the bucket's size against the plan
diskmoraine ls <prefix>
```

Team notes, and who does what: `NOTES.md`.
