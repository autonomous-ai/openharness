// Where each scan of a reel lives in the bucket: one folder a reel, its scans numbered from 1.
function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

function folderOf(reel) {
  return `reels/${reel.year}-${reel.reel.toLowerCase()}-${slug(reel.title)}`
}

function keysOf(reel) {
  return Array.from({ length: reel.scans }, (_, i) => `${folderOf(reel)}/${String(i + 1).padStart(4, '0')}.tif`)
}

module.exports = { folderOf, keysOf }
