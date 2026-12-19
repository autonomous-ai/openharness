// Looks for tape with nobody speaking that a transcript does not say so of (docs/transcripts.md).
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { seconds } from '../src/captions.js'
import { pick, read, top } from './data.js'

const name = pick(readdirSync(join(top, 'transcripts')).map((file) => file.replace('.txt', '')).sort(), 'transcript')
const lines = read('transcripts', `${name}.txt`).trim().split('\n')
const at = (line) => line.slice(1, 9)
const gaps = lines.slice(1).map((line, i) => [lines[i], line]).filter(([a, b]) => seconds(at(b)) - seconds(at(a)) > 120 && !a.endsWith('[silence]'))
for (const [a, b] of gaps) console.log(`transcripts/${name}.txt: nothing between [${at(a)}] and [${at(b)}], and no [silence] line`)
console.log(`${name}: ${lines.length} lines, ${gaps.length === 0 ? 'no gap left unsaid' : `${gaps.length} gap to mark`}`)
if (gaps.length > 0) process.exitCode = 1
