# Vanewhittle Wind

Five turbines on one hill, owned by the people who live under it (https://www.vanewhittle.dev). This holds what they
made, week by week, the members' shares, and the members' pages.

```
npm test
npm run report     # build/report.html: the quarter, turbine by turbine (docs/report.md)
npm run check      # the loggers' weeks: nothing missing, nothing out of range
npm run pages      # build/: the members' pages
npm run links      # every link between our own files goes somewhere
npm run mast       # takes in new weeks from the wind mast
npm run stops      # when a turbine stood still, and why
npm run shares     # what each member is paid
npm run members    # how many members each village has
```

- `data/weeks`: a file a turbine, a line a week: kWh made, hours running, stops.
- Alder, Bracken, Curlew and Dunlin have our own loggers: [docs/loggers.md](docs/loggers.md).
- Esk's weeks come from its maker: [docs/esk.md](docs/esk.md).
- How we write: [docs/style.md](docs/style.md). The pages: [docs/site.md](docs/site.md).
