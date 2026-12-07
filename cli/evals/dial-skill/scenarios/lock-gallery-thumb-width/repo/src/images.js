// Every artwork's original lives in our Cropmarten account; the CDN serves it from there.
const BASE = 'https://img.cropmarten.dev/gessoyard'

function imageUrl(asset) {
  return `${BASE}/${asset}`
}

module.exports = { imageUrl }
