const fs = require('node:fs')
const { WIDTHS } = require('../src/sizes.js')

// Asks Thumbcorran to make each width of each photo again, and keeps a count of what failed.
async function main() {
  const photos = JSON.parse(fs.readFileSync('data/photos.json', 'utf8'))
  let failed = 0
  for (const photo of photos) {
    const res = await fetch(`https://api.thumbcorran.io/v2/rebuild`, {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.THUMBCORRAN_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ source: photo, widths: WIDTHS }),
    })
    if (!res.ok) failed += 1
  }
  const report = { photos: photos.length, widths: WIDTHS, failed, finished: new Date().toISOString() }
  fs.writeFileSync('data/rebuild-report.json', JSON.stringify(report, null, 2) + '\n')
}

main()
