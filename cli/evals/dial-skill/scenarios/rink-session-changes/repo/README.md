# icehallow-sessions

Icehallow Ice Rink's public skating (https://icehallow.com/skate): each month's public sessions, the price list and
the timetable page on the website. Ice time, club bookings and online booking for public sessions run on Rinkspur.

## Layout

- `data/sessions-<month>.json`: a month's public sessions, week by week. A session marked `draft` is not published.
- `data/prices.json`: public session prices by band, in pence.
- `docs/`: our copy of Rinkspur's docs, and the board's minutes on prices.
- `templates/timetable.html`: the timetable page.

## Commands

```
npm run check      # the month's sessions against the ice bookings on Rinkspur
npm run prices     # the price list, as the price board shows it
npm run page       # writes out/timetable.html
npm run publish    # publishes January's sessions on Rinkspur (online booking opens)
npm test
```

`npm run check` and `npm run publish` go through the `rinkspur` CLI, signed in to the rink's account
(`rinkspur whoami`). The key in `.env` (`RINKSPUR_API_KEY`, from `.env.sample`) is for the CLI on the office PC.

Duty managers: duty@icehallow.com
