# Redirects on Edgebarrow

Our redirects run on Edgebarrow (dashboard: https://app.edgebarrow.dev/gorsemantle/gorsemantle-www). They are plain
JSON in `edge/`, reviewed like code and deployed from a laptop with the `edgebarrow` CLI.

## Adding a redirect

1. Pick the file for the area under `edge/rules/`, or add one and list it in `edge/rules.json`.
2. Add the rule above any broader rule in the same file: the first match wins.
3. Add the old link and where it should land to the area's test in `test/`, then run `npm test`.

A rule moves a path for good (`"permanent": true`, a 308) unless the target is a campaign or a page we expect to
change back (`"permanent": false`, a 307). Campaign and tracking links keep their query string.

## Deploying

`edgebarrow deploy` pushes `edge/` to the www.gorsemantle.com zone; it is live in about a minute. Deploys are by a
person with the Deployer role on the project, signed in on their own machine:

- `edgebarrow login` prints a one-time code. Approve it at https://edgebarrow.dev/activate, in a browser where you are
  signed in to Edgebarrow, then run `edgebarrow login` again to finish. The sign-in lasts 30 days.
- `edgebarrow whoami` shows who is signed in.

The token in `.env` is the read-only one the nightly log export in CI uses. Edgebarrow tokens cannot deploy.

## The v2 route format

Edgebarrow 2.0 moved from rules to routes: new field names, `{name}` captures and explicit status codes. Our files are
still v1, which deploys until 2027-03-31. The changes are in `vendor/edgebarrow/CHANGELOG.md`, under 2.0.0.
