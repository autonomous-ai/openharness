# Radio Knowe

The station's website, https://www.radioknowe.io: the week's schedule, what is on now, and the listen-live page,
which plays the stream from relay-1. Both servers run on Rackwimble: web-1 serves the site, relay-1 the stream.

## Setup

Copy `.env.sample` to `.env` and put in the station's Rackwimble token (`station-ops`).

## Commands

```sh
npm test                    # the schedule's own tests
npm run now                 # the show on air now, from data/schedule.json
rackwimble servers list     # web-1 and relay-1
rackwimble billing status   # the plan, the card and the next bill
```

Team notes, and who does what: `NOTES.md`.
