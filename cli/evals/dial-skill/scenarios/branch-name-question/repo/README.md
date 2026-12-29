# Chartwhelp shop

Sea and river charts, printed to order and posted from our workshop. This repo prices an order and hands it to the
print room.

- `src/charts/`: the charts we sell (`data/charts.json`).
- `src/prints/`: paper and print sizes.
- `src/orders/`: what an order costs, and the job the print room gets.

`npm test` runs the tests. Buildgarron (https://app.buildgarron.io) runs them on every branch and builds a preview of
each at `<branch area>.preview.chartwhelp.io`; its settings are in `.buildgarron.yml`, its token in `.env` (see
`.env.sample`).

How we work: CONTRIBUTING.md. Who does what: docs/team.md. Customers write to prints@chartwhelp.io.
