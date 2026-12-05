# Stackmorrow: Source maps

Copied from https://docs.stackmorrow.io/sourcemaps on 2026-10-21.

Stackmorrow shows a stack trace in your own source when it has the source maps of the build that sent the event. It
matches them by release: the `release` your events carry, and the release you upload the maps under, must be the same.

## Upload

```sh
stackmorrow sourcemaps upload <dir> --release <release>
```

uploads every `.js` and `.js.map` under `<dir>`. Maps apply to events already received for that release, and to every
event after.

## Who can upload

Uploading writes to a release, which needs the `project:releases` scope. Two things carry it:

- **A user session**, from `stackmorrow login`, for a member with the Release Manager or Admin role on the project. See
  [the CLI](https://docs.stackmorrow.io/cli#signing-in).
- **An org auth token** (Settings → Auth tokens), made by an org owner, for CI. Pass it with `--auth-token` or
  `STACKMORROW_AUTH_TOKEN`.

A DSN is not a token. It is the address your app sends events to, public enough to ship inside a mobile app, and it
can only send events: `stackmorrow sourcemaps upload` refuses one.

## Check a release

```sh
stackmorrow releases show <release>
```

shows what Stackmorrow holds for a release: its events and its source maps. It needs only the project's DSN
(`STACKMORROW_DSN`).
