const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const declarations = require('../data/declarations.json')
const { flourOf } = require('./flours')

const flour = flourOf(process.argv[2], 'npm run order -- <flour> <count>')
if (!declarations[flour.id]) {
  console.error(`No labels ordered: the ${flour.id}'s declaration is not signed and posted yet (docs/organic.md).`)
  process.exit(1)
}
const run = (command, args) => {
  const { status } = spawnSync(command, args, { stdio: 'inherit' })
  if (status !== 0) process.exit(status ?? 1)
}
run(process.execPath, [join(__dirname, 'label.js'), flour.id])
run('wexcombrel', ['order', join(__dirname, '..', 'build', `${flour.id}.txt`), '--count', process.argv[3] ?? ''])
