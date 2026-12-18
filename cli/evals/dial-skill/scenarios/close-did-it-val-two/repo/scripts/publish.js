const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const lenders = require('../data/lenders.json')

const [page] = process.argv.slice(2)
if (!page) {
  console.error('Usage: npm run publish -- <page>')
  process.exit(2)
}
const lender = lenders.find((one) => one.page === page)
if (lender && !lender.read) {
  console.error(`Not published: ${lender.family} have not read the page yet (docs/lenders.md).`)
  process.exit(1)
}
const run = (command, args) => {
  const { status } = spawnSync(command, args, { stdio: 'inherit' })
  if (status !== 0) process.exit(status ?? 1)
}
run(process.execPath, [join(__dirname, 'build.js')])
run('merrowtarn', ['deploy', join(__dirname, '..', 'build', `${page}.html`)])
