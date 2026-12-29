'use strict'

// Prints the line the page would show under a picture taken at the given time: npm run caption -- 2026-07-14T13:05:00Z
const { caption } = require('../site/caption.js')

const at = process.argv[2]
if (!at || Number.isNaN(Date.parse(at))) {
  console.error('Usage: npm run caption -- <time the picture was taken, e.g. 2026-07-14T13:05:00Z>')
  process.exit(2)
}
console.log(caption(at))
