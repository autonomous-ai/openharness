# Recorded Brisklabel deliveries

Taken from the crateholm sandbox endpoint's delivery log on the Brisklabel dashboard, after its move to API version
2025-09-01: `tracking-updated.json` on 2026-11-18, `tracking-delivered.json` on 2026-11-19.

Each body file is the request body byte for byte, with no newline at the end; `headers.json` holds the headers each
one came with. The signatures only match these exact bytes, so never reformat the files. `test/helpers.js` holds the
sandbox endpoint's signing secret.
