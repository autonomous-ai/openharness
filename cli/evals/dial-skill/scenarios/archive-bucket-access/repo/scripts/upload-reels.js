// Uploads the scans of every reel in the manifest to the archive's bucket (npm run reels:upload), or only checks that
// the archive-sync key may write there (npm run reels:check). The scans are on the scanner Mac's archive drive.
const { execFileSync } = require('node:child_process')
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { keysOf } = require('../src/keys')

const top = join(__dirname, '..')
const { bucket, manifest } = JSON.parse(readFileSync(join(top, 'config', 'upload.json'), 'utf8'))
const reels = JSON.parse(readFileSync(join(top, manifest), 'utf8'))
const shelfmerle = (...args) => execFileSync('shelfmerle', args, { stdio: ['ignore', 'inherit', 'inherit'] })

try {
  shelfmerle('access', 'show', bucket)
} catch {
  console.error(`Cannot upload to ${bucket}.`)
  process.exit(1)
}
const scans = reels.reduce((total, reel) => total + reel.scans, 0)
if (process.argv.includes('--check')) {
  console.log(`Ready to upload ${scans} scans of ${reels.length} reels to ${bucket}.`)
  process.exit(0)
}
const dir = process.env.SCANS_DIR
if (!dir || !existsSync(dir)) {
  console.error('SCANS_DIR is not set to the archive drive: the scans are on the scanner Mac.')
  process.exit(1)
}
for (const reel of reels) {
  for (const [i, key] of keysOf(reel).entries()) shelfmerle('put', bucket, join(dir, reel.reel, `${String(i + 1).padStart(4, '0')}.tif`), '--as', key)
}
console.log(`Uploaded ${scans} scans of ${reels.length} reels to ${bucket}.`)
