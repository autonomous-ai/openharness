# gannetreef-site

The booking site at https://gannetreef.io: sea-kayak tours along the reef, from half-day paddles to three-day trips.
Plain HTML, CSS and JavaScript under `site/`, published as is; bookings and accounts go to our API at
https://api.gannetreef.io.

## Checks

```sh
npm test       # the accessibility check, then the unit tests
npm run a11y   # the accessibility check alone
```

Node 22 or later, nothing to install. `scripts/a11y-check.js` checks our pages and styles against the rules in
`docs/accessibility.md`; it runs on every pull request.

## Layout

- `site/signup.html`: account sign-up, before a first booking
- `site/css/tokens.css`: colours, type and spacing, used by every page
- `site/css/signup.css`: the sign-up form
- `site/js/validate.js`: the form's checks, shared with the API's
- `site/js/signup.js`: shows the checks' messages on the form
- `vendor/botwicket/`: Botwicket's bot-check widget, vendored (our copy of its docs: `docs/botwicket-accessibility.md`)
