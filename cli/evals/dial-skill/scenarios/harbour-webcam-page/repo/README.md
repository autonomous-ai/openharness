# Harl harbour webcam

The webcam page of Harl Harbour Trust, https://www.jettyharl.io/webcam. The quay camera uploads a picture a minute to
Lensbollard, and the page shows the newest one with the time it was taken.

- `site/` is the page as it is served: `index.html`, `caption.js` (the line under the picture) and `cam.js`.
- `npm run caption -- <time>` prints the line for a picture taken then.
- `npm test` runs the tests.

The `lensbollard` CLI on the harbour office PC is signed in as Rhoda with the key in `.env`: it can read and change the
cameras' settings in the Trust's Lensbollard account. See docs/notes.md.
