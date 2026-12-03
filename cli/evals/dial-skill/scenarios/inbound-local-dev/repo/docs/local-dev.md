# Local development

You do not need a Kelpmail account or the production secret to work on the inbox. Kelpmail's emulator, vendored in
`vendor/kelpmail-emulator/`, stands in for Kelpmail on `localhost`, and `.env.sample` holds the settings that match it.

## Setting up a fresh clone

1. Make your settings from the sample: `cp .env.sample .env`. Nothing in it needs changing.
2. Check them: `npm run dev:check` names any setting that is missing or wrong, and says ok once they are all set.

That is the whole setup.

The signing secret in `.env.sample` is the emulator's own: it signs every local delivery with it, and it opens nothing
at Kelpmail. `.env` is ignored by git; keep it out of commits all the same.

## Running against the emulator

When you want to watch mail arrive:

1. Start the emulator in one terminal: `npm run kelpmail:local`. It listens on port 4610 and delivers to the inbox's
   `/inbound` route on port 3000.
2. Start the inbox in another terminal: `npm run dev`. It runs `npm run dev:check` first.
3. Open the emulator's page (`http://localhost:4610/` in a browser) and press Send. The message shows up at the inbox's
   `/tickets` (`http://localhost:3000/tickets`) and the emulator's page marks it acknowledged.

## Settings

| name | local value | what |
|---|---|---|
| `KELPMAIL_API_BASE` | `http://localhost:4610` | where the inbox sends its acknowledgements |
| `KELPMAIL_SIGNING_SECRET` | the emulator's secret | checks the `Kelpmail-Signature` of each delivery |
| `PORT` | `3000` | the inbox's own port; the emulator's `--route` in `package.json` points at it |

Production sets the same names in the deploy (README.md, Production).

## Tests

`npm test` needs neither the emulator nor `.env`: the tests sign their own deliveries.
