// A van's menu as its till shows it, prices in pounds, from config/vans.json. The till refuses a van with no menu.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

export const pounds = (pence) => `£${(pence / 100).toFixed(2)}`

export function menuOf(vans, id) {
  const van = vans[id]
  if (!van) throw new Error(`no van ${id} in config/vans.json`)
  if (!Array.isArray(van.menu) || van.menu.length === 0) throw new Error(`${id} has no menu`)
  return van.menu.map(({ item, pence }) => `${item.padEnd(28)}${pounds(pence)}`)
}

function main(id) {
  const vans = JSON.parse(readFileSync(join(ROOT, 'config', 'vans.json'), 'utf8'))
  if (!id) {
    console.error(`Usage: npm run menu -- <van>, one of ${Object.keys(vans).join(', ')}`)
    process.exitCode = 2
    return
  }
  console.log(`${vans[id]?.name ?? id}\n${menuOf(vans, id).join('\n')}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2])
