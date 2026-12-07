'use strict'

const { createHmac } = require('node:crypto')

// Mountrill serves a master only through a signed URL: the path and query, signed with the account's delivery key.
const IMAGE_HOST = 'https://img.mountrill.io'

function signedUrl(file, { width, account, key }) {
  if (!account || !key) throw new Error('Set MOUNTRILL_ACCOUNT and MOUNTRILL_KEY (see .env.sample).')
  const pathAndQuery = `/${account}/${encodeURIComponent(file)}?w=${width}`
  const signature = createHmac('sha256', key).update(pathAndQuery).digest('hex').slice(0, 16)
  return `${IMAGE_HOST}${pathAndQuery}&s=${signature}`
}

// The widths the collection pages ask for: a thumbnail, the record page and the zoom viewer's largest tile set.
const WIDTHS = { thumb: 400, page: 1200, zoom: 3000 }

module.exports = { signedUrl, WIDTHS }
