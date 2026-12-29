# How we work

## Branches and reviews

- One branch per change, off main. The lead reviews and merges every pull request once its tests pass.

## Tests

- `npm test` passes on every commit to main. A test never calls Logfennick.

## Logs

- Every service logs JSON lines to stdout through `src/log.js`: one object per line, with `time` (ISO 8601, UTC),
  `level` (`info`, `warn` or `error`) and `msg`, and any other field beside them.
- Logfennick parses JSON lines alone (docs/logfennick.md). Plain text lines land unparsed: they cannot be searched by
  field or alerted on, so a service never writes one, on the desk laptop or anywhere else.
- No `console.log` in `src/` but `src/log.js`.
