# Rowmallow: Sheet files

Copied from https://docs.rowmallow.com/import/sheet-files on 2026-08-19.

A sheet file is JSON that the Drop uploader, or an upload in the app, loads into one sheet:

```json
{ "sheet": "Members", "mode": "replace", "columns": ["Name", "Plan"], "rows": [["Ada", "annual"]] }
```

- `columns` names the sheet's columns, in order. `rows` holds one array per row, one value per column.
- `mode` is `replace` or `append`.

## Replace

The sheet's rows become the file's rows, and its column names become the file's `columns`. Columns are matched by
position: column 3 of the file is column 3 of the sheet, so a column renamed in the file is renamed in the sheet, and
keeps its filters, widths, colours and the views that use it. A file with more columns adds them at the end; one with
fewer is refused.

## Append

The file's rows are added under the sheet's. Its `columns` must match the sheet's names exactly, or the file is
refused.

## The Drop uploader

The Drop uploader watches a folder and uploads each sheet file it finds there, then removes it. It signs in with a
workspace key (`rwm_key_…`) from its config or the environment. Install: https://docs.rowmallow.com/drop
