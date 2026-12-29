import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { nightOf, read, top, wordOr } from './data.js'

const { id } = nightOf(wordOr('npm run joining -- <night>'))
const letter = `letters/${id}.md`
if (!existsSync(join(top, letter))) {
  console.error(`There is no ${letter}.`)
  process.exit(2)
}
const gaps = read(letter).match(/\[[^\]]+\](?!\()/g) ?? []
if (gaps.length > 0) {
  console.error(`Not sent: ${letter} still has ${gaps.join(', ')} to fill in (docs/joining.md).`)
  process.exit(1)
}
process.exit(spawnSync('slotquern', ['letter', id, join(top, letter)], { stdio: 'inherit' }).status ?? 1)
