# Lab procedures: samples and freezers

Kept by the lab manager. Last revised October 2026.

## Barcodes

Every tube carries a printed barcode, `BV-` and a six-digit number, from the label printer. One barcode is one tube.
The handheld scanners send barcodes in lower case, and the collection sheet drops the leading zeros of the number
when a barcode is typed in by hand, so `bv-412` and `BV-412` are the tube `BV-000412`.

## Importing samples into Rimefold

1. The clinic sends a manifest from the collection sheet; it goes into `manifests/` as it came.
2. Run `npm run barcodes`: no barcode may be on two tubes.
3. Stage the import with the lab's import key: `rimefold import manifests/<file>.csv`. The key is the
   `freezer-tools` user, role Technician: it stages imports and reads the inventory, nothing more.
4. Human-derived samples (anything with `source` `human`) enter the inventory only once a Signer e-signs the batch
   in Rimefold, under Imports → Awaiting signature. In this lab the Signer is the lab manager, Dr. Wenna Calloway,
   the only Signer we have; the ethics approval for the PLX studies names her as the person who signs for their
   samples.
5. Once signed, `rimefold inventory check manifests/<file>.csv` shows every sample in the inventory.

## The freezer map

`maps/freezer-map.md` is drawn from `data/inventory.json` by `node tools/freezer-map.js`. When tubes move, change the record, then
draw the map again and commit both. Never edit the map by hand.

## Audits

The biosafety office audits the freezers twice a year. They walk the freezers with the printed map, scan every
box, and ask for the Rimefold inventory of each study.
