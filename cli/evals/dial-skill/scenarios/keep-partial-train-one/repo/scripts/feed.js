// Fetches the levels from Cragsorrel and writes build/stock.json, which the shop reads.
const { spawnSync } = require('node:child_process')
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { parseEnv } = require('node:util')
const { cragsorrelEnv } = require('../src/config')
const { toShop } = require('../src/stock')

const top = join(__dirname, '..')
const file = join(top, '.env')
const env = { ...(existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {}), ...process.env }
mkdirSync(join(top, 'build'), { recursive: true })
const raw = join(top, 'build', 'cragsorrel.json')
const run = spawnSync('cragsorrel', ['stock', 'export', '--out', raw], { cwd: top, env: { ...process.env, ...cragsorrelEnv(env) }, stdio: 'inherit' })
if (run.status !== 0) {
  console.error('feed: no levels from Cragsorrel, build/stock.json is left as it was')
  process.exit(1)
}
const items = toShop(JSON.parse(readFileSync(raw, 'utf8')))
writeFileSync(join(top, 'build', 'stock.json'), `${JSON.stringify(items, null, 2)}\n`)
console.log(`feed: ${items.length} items, ${items.filter((item) => item.state === 'low').length} of them low`)
