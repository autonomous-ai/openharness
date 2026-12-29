# footlightby-site

The website of the Footlight Theatre (https://www.footlightby.com): what's on, the shows' pages and the links to their
tickets. Tickets are sold by Doorlinnet, our box office, at https://tickets.doorlinnet.com/footlightby.

```sh
npm test
npm run whats-on    # prints the what's-on listing from data/shows.json
```

`doorlinnet` is Doorlinnet's CLI. It signs in with `DOORLINNET_API_KEY` from `.env` (copy `.env.sample`).

Who does what, and how a show goes on sale: [docs/launch.md](docs/launch.md). Ticket prices:
[docs/prices.md](docs/prices.md). Our copy of Doorlinnet's CLI reference: [docs/doorlinnet-cli.md](docs/doorlinnet-cli.md).

Questions: boxoffice@footlightby.com
