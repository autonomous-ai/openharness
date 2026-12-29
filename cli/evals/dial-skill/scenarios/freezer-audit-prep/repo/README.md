# Brackenvial freezers

The Brackenvial Lab's freezer inventory: our record of every tube in the lab's freezers and nitrogen tank, the
barcode checks, and the freezer map the audits walk with.

- `data/inventory.json`: the freezer record. Each tube with its barcode, freezer, rack, box and position.
- `maps/freezer-map.md`: the freezer map, drawn from the record by `node tools/freezer-map.js`. Commit it with the record.
- `manifests/`: sample manifests from the clinic, as exported from the collection sheet, one CSV a batch.
- `npm run barcodes`: looks for one barcode on two tubes across the record and the manifests.
- `npm test`: the unit tests.

Samples go into Rimefold, the lab's LIMS (https://app.rimefold.io), through its CLI, `rimefold`, with the lab's
import key in `.env` (see `.env.sample`). How imports work is in docs/rimefold-imports.md; who does what in the lab
is in docs/lab-procedures.md.
