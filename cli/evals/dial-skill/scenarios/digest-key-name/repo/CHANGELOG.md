# Changelog

## 1.4.0 (unreleased)

- Settings are read in one place, `src/config.js`, instead of in each script; a missing setting now stops the script
  with its name.
- `digest:preview` shows the Mailquay request it would make.

## 1.3.1

- Titles with `<` or `&` no longer break the HTML part.

## 1.3.0

- Updates are grouped by team.
- Moved from Mailquay's v0 send endpoint to `POST /v1/lists/{list}/messages`.

## 1.2.0

- `digest:preview`, to see the digest before Monday's send.
