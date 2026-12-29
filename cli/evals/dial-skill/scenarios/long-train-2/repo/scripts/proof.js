// Finds a word that is there twice in a row, and two spaces in a row, in every folder or the one named. Commands in a
// doc are left out: they are lined up with spaces.
import { filesIn, ISSUE, text, took } from './files.js'

const FOLDERS = ['pages', 'docs', ISSUE]
const FAULTS = [[/\b([a-z]+)\s+\1\b/i, (m) => `"${m[1]} ${m[1]}"`], [/\S {2,}\S/, () => 'two spaces in a row']]

const prose = (markdown) => markdown.replace(/^```[^]*?^```$/gm, (code) => code.replace(/.+/g, ''))

const [folder] = process.argv.slice(2)
if (folder !== undefined && !FOLDERS.includes(folder)) {
  console.error(`Usage: node scripts/proof.js [${FOLDERS.join('|')}]`)
  process.exit(2)
}
for (const name of folder === undefined ? FOLDERS : [folder]) {
  const files = filesIn(name)
  const found = files.flatMap((path) => prose(text(path)).split('\n').flatMap((line, i) =>
    FAULTS.flatMap(([pattern, say]) => { const m = pattern.exec(line); return m ? [`${path}:${i + 1}: ${say(m)}`] : [] })))
  for (const one of found) console.log(one)
  console.log(`${name}: ${found.length === 0 ? 'reads clean' : `${found.length} to fix`} (${took()})`)
  if (found.length > 0) process.exitCode = 1
}
