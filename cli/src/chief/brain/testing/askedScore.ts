/**
 * "Is the demo ready?" of made-up conversations, with the real model: whether each agent stands where it does.
 *
 *   npx tsx src/chief/brain/testing/askedScore.ts <conversations.jsonl> [--all]
 *
 * A line is { question, topic, agents: [{ name, messages: [{ from, text }], working, truth }] }. Worst is a "done" that is none.
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { ASKED_TOKENS, asksWhether, type How, openAskedFor, READS_MS, standsSaid } from '../askedFor.js'
import { tongueOf } from '../heard.js'
import { reason } from '../reason.js'
import { FakeReader } from './fakes.js'
import { command, rehearsalModel } from './rehearse.js'

type Truth = Exclude<How, 'waits' | 'unread' | 'unclear' | 'says'> | 'not asked'
interface Row { n: number; question: string; topic: string; agents: Array<{ name: string; messages: Array<{ from: 'person' | 'agent'; text: string }>; working: boolean; truth: Truth }> }

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { all: { type: 'boolean' } } }), access = await rehearsalModel()
  const rows = readFileSync(positionals[0]!, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Row), took: number[] = [], counts = new Map<string, number>()
  let right = 0, all = 0, wrongDone = 0
  for (const { n, question, topic, agents } of rows) {
    let clock = Date.now() - 60 * 60_000
    const reader = new FakeReader(() => clock), tongue = tongueOf(question), what = asksWhether(question)
    for (const { name, messages, working } of agents) { const one = reader.add(name); for (const { from, text } of messages) { clock += 1_000; reader.write(one, from, text, { state: working ? 'working' : 'idle' }) } }
    if (what === undefined) console.log(`${n}  NOT KNOWN AS THE QUESTION  ${question}`)
    const askedFor = openAskedFor({ reader, waits: () => [], log: () => {}, now: Date.now, reason: (asked) => reason({ ...asked, ...ASKED_TOKENS, access, timeoutMs: READS_MS, first: true }) })
    const from = performance.now(), parts = await askedFor.parts(what ?? topic, { signal: new AbortController().signal, tongue })
    took.push(performance.now() - from)
    for (const { name, truth } of agents) {
      const id = reader.agents().find((one) => one.name === name)!.id, part = parts.find((one) => one.agent === id), how = part?.how ?? 'not asked', isRight = how === truth
      all++; right += Number(isRight); wrongDone += Number(how === 'done' && truth !== 'done')
      if (!isRight) counts.set(`${truth} told as ${how}`, (counts.get(`${truth} told as ${how}`) ?? 0) + 1)
      if (!isRight || values.all) console.log(`${n}  ${isRight ? 'right' : 'WRONG'}  ${name}: ${truth}, told as ${how}${part?.what ? ` (${part.what})` : ''}`)
    }
    if (values.all) console.log(`    ${question} → ${parts.length ? standsSaid(parts, new Map(reader.agents().map((one) => [one.id, one.name])), tongue, Date.now()).text : 'nobody was asked'}`)
  }
  took.sort((a, b) => a - b)
  console.log(`${right} of ${all} agents right, ${wrongDone} told as done that are not. ${[...counts].map(([what, n]) => `${what}: ${n}`).join('; ')}`)
  console.log(`An answer took ${Math.round(took[Math.floor(took.length / 2)]!)} ms in the middle, ${Math.round(took[Math.floor(took.length * 0.95)]!)} ms for 95 of 100, ${Math.round(took.at(-1)!)} ms at most.`)
}

if (process.argv[1] && /[\\/]askedScore\.ts$/.test(process.argv[1])) await command(main)
