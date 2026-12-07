// Lists every vendored package, nested copies too, with its version, its licence and any deprecation its author set.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

function packagesUnder(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.name.startsWith('@')) return packagesUnder(path)
    const manifest = join(path, 'package.json')
    const own = existsSync(manifest) ? [{ path, ...JSON.parse(readFileSync(manifest, 'utf8')) }] : []
    return [...own, ...packagesUnder(join(path, 'node_modules'))]
  })
}

const rows = packagesUnder('vendor').map(({ path, name, version, license, deprecated }) =>
  [name, version, license ?? '(none)', relative('.', path), deprecated ? 'deprecated' : ''])
const widths = [0, 1, 2, 3].map((i) => Math.max(...rows.map((row) => row[i].length), 8))
console.log(['PACKAGE', 'VERSION', 'LICENSE', 'PATH'].map((head, i) => head.padEnd(widths[i])).join('  ').trimEnd())
for (const row of rows) console.log(row.map((cell, i) => (i < 4 ? cell.padEnd(widths[i]) : cell)).join('  ').trimEnd())
