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
// A versioned file that is already there with the same bytes is skipped, not refused (scripts/gcs_put_once.py), so
// publishing an older release again would move the manifest back: refused here, by X.Y.Z (#5406). The same version
// passes, as a rerun must.
const release = (value) => /^\d+\.\d+\.\d+$/.test(String(value)) ? String(value).split('.').map(Number) : undefined
const published = release(data[key]?.version)
const publishing = release(version)
if (published && publishing) {
  const order = publishing.findIndex((part, index) => part !== published[index])
  if (order !== -1 && publishing[order] < published[order]) {
    process.stderr.write(`error: ${version} is older than the published ${data[key].version}; nothing was written\n`)
    process.exit(1)
  }
}

data[key] = {
  version,
  cli: { url: cliUrl, sha256: cliSha, size: Number(cliSize) },
  notify: { url: notifyUrl, sha256: notifySha, size: Number(notifySize) },
  ...(inboxUrl === undefined ? {} : { inbox: { url: inboxUrl, sha256: inboxSha, size: Number(inboxSize) } }),
}

writeFileSync(dst, JSON.stringify(data, null, 2) + '\n')
