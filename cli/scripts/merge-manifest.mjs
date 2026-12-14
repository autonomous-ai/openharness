// Merge ONE key into the GCS metadata.json (download-merge-reupload), leaving other keys (e.g. the
// device `commander` entry) untouched. Paths/values come via argv so no stdin/pipe is claimed.
// The inbox triple is optional so a caller with no inbox.mjs writes the entry as before; a partial one
// is a caller bug, refused before anything is written
// (docs/plans/2026-11-27-windows-follower-ram-design.md section 4).
import { writeFileSync } from 'fs'
import { readDocument } from './lib/runtimeManifest.mjs'

const args = process.argv.slice(2)
if (args.length !== 10 && args.length !== 13) {
  process.stderr.write(
    'usage: merge-manifest.mjs <src> <dst> <key> <version> <cliUrl> <cliSha> <cliSize> ' +
      '<notifyUrl> <notifySha> <notifySize> [<inboxUrl> <inboxSha> <inboxSize>]\n',
  )
  process.exit(2)
}
const [src, dst, key, version, cliUrl, cliSha, cliSize, notifyUrl, notifySha, notifySize, inboxUrl, inboxSha, inboxSize] =
  args

// The manifests' one reader: a missing or empty one is {}, and one that does not read as an object stops the merge, so a
// publish never drops the keys of a manifest it could not read (#5406).
let data
try {
  data = readDocument(src)
} catch (error) {
  process.stderr.write(`error: ${src}: ${error.message}; nothing was written\n`)
  process.exit(1)
}

data[key] = {
  version,
  cli: { url: cliUrl, sha256: cliSha, size: Number(cliSize) },
  notify: { url: notifyUrl, sha256: notifySha, size: Number(notifySize) },
  ...(inboxUrl === undefined ? {} : { inbox: { url: inboxUrl, sha256: inboxSha, size: Number(inboxSize) } }),
}

writeFileSync(dst, JSON.stringify(data, null, 2) + '\n')
