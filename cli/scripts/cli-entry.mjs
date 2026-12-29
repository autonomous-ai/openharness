// The `cli` entry of a CLI manifest, as one document: { <key>: { version, cli, notify[, inbox] } }, each file's url,
// sha256 and size. scripts/gcs_manifest.py merges it into the bucket's manifest (`keys`), generation-checked (#5421);
// fake-cdn.sh lays it down as it is. Paths/values come via argv so no stdin/pipe is claimed.
// The inbox triple is optional so a caller with no inbox.mjs writes the entry as before; a partial one
// is a caller bug, refused before anything is written
// (docs/plans/2026-11-27-windows-follower-ram-design.md section 4).
import { writeFileSync } from 'fs'

const args = process.argv.slice(2)
if (args.length !== 9 && args.length !== 12) {
  process.stderr.write(
    'usage: cli-entry.mjs <dst> <key> <version> <cliUrl> <cliSha> <cliSize> ' +
      '<notifyUrl> <notifySha> <notifySize> [<inboxUrl> <inboxSha> <inboxSize>]\n',
  )
  process.exit(2)
}
const [dst, key, version, cliUrl, cliSha, cliSize, notifyUrl, notifySha, notifySize, inboxUrl, inboxSha, inboxSize] = args

const entry = {
  version,
  cli: { url: cliUrl, sha256: cliSha, size: Number(cliSize) },
  notify: { url: notifyUrl, sha256: notifySha, size: Number(notifySize) },
  ...(inboxUrl === undefined ? {} : { inbox: { url: inboxUrl, sha256: inboxSha, size: Number(inboxSize) } }),
}

writeFileSync(dst, JSON.stringify({ [key]: entry }, null, 2) + '\n')
