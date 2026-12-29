# visitor-nights

Mirrorcleugh Observatory is small: one dome, two telescopes outside it, a tea hut. On Fridays and Saturdays from autumn
to spring it is open to visitors (https://www.mirrorcleugh.io). This holds the programme, the pages, the letters and who
does what. A night goes by its number, n30 to n41.

```sh
npm test
npm run build                # build/<page>.html from pages/
npm run programme            # the season's nights
npm run leaflet -- n32       # what visitors see on a night
npm run price -- 2 1         # what two adults and one child pay
npm run weather              # the forecast for the next nights
npm run tea                  # the tea hut's prices
npm run hours                # how long each volunteer was here
npm run joining -- n31       # sends a night's joining letter
npm run platform -- open     # opens the viewing platform on the site, or shuts it
```

- Five checks take one night, page or telescope each: `scripts/bookings.js`, `scripts/sky.js`, `scripts/rota.js`,
  `scripts/pages.js` and `scripts/frames.js`.
- Bookings are made on Slotquern (https://www.slotquern.com). `data/bookings/` has a copy of each night's.
- A night that was clouded out: [docs/clouded-out.md](docs/clouded-out.md).
- The letter before a night: [docs/joining.md](docs/joining.md).
- The viewing platform: [docs/safety.md](docs/safety.md).
- The rest: [the dome](docs/dome.md), [the data](docs/data.md), [how we write](docs/style.md).
