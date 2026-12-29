# Farecoble tickets

Tickets for the Farecoble island ferry: sailings, bookings, the crossing manifest, and the emails a passenger gets.

- `src/queues.js`: the jobs we run on Queueshingle (https://console.queueshingle.com), and how each retries, from
  `config/queues.json`.
- `src/jobs/`: one file per job.

`npm test` runs the tests; none of them calls Queueshingle. The key goes in `.env` (see `.env.sample`). The
Queueshingle parts we use: docs/queueshingle-api.md.

Who does what: docs/team.md. Why things are the way they are: docs/decisions/. Passengers write to
tickets@farecoble.io.
