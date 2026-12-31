/** What stands behind an order in the same breath, on the real model: npx tsx src/chief/brain/testing/behindScore.ts */
import { asBehind, behindOf } from '../behindIt.js'
import { readingSaid, readsAs } from '../reads.js'
import { BEHIND_CASES } from './behindCases.js'

const AT_ONCE = 12

async function main(): Promise<void> {
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }
  const all = BEHIND_CASES.flatMap(({ said, ...one }) => Object.entries(said).flatMap(([is, words]) => words.map((heard) => ({ ...one, is, heard }))))
  const left = [...all], took: number[] = [], wrong: string[] = [], right: Record<string, number> = {}, of: Record<string, number> = {}
  let none = 0
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const since = Date.now(), asked = asBehind(one.who, one.words, one.heard, one.tongue, one.heard.includes(one.other) ? one.other : undefined), reading = await readsAs(asked, access, new AbortController().signal), got = behindOf(reading, one.heard, one.heard.includes(one.other)), kind = `${one.tongue} ${one.is}`
      took.push(Date.now() - since)
      if (!reading) none++
      of[kind] = (of[kind] ?? 0) + 1
      if (got === one.is) right[kind] = (right[kind] ?? 0) + 1
      if (process.argv.includes('--all') || got !== one.is) wrong.push(`  ${one.who}, "${one.heard}" ${one.is}, taken as ${got}: ${reading ? `${readingSaid(reading, asked.d.options)} ${[...reading.options, ...Object.values(reading.ways)].map((n) => Math.round(n * 100)).join('/')}` : 'no answer'}`)
    }
  }))
  took.sort((a, b) => a - b)
  console.log(`${Object.entries(of).map(([kind, n]) => `${kind} ${right[kind] ?? 0} of ${n}`).join(' · ')}${none ? ` · ${none} without an answer` : ''}. ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.\n${wrong.join('\n')}`)
}

if (process.argv[1] && /[\\/]behindScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
