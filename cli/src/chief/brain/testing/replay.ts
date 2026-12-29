/**
 * Kept events run through Think at speed, with the real model: every decision it would have opened, beside the message
 * it came from and what the person wrote to that agent afterwards. Nothing is sent, and nothing is kept.
 *
 *   npx tsx src/chief/brain/testing/replay.ts <Chief's folder, or its events/> [--since 6h] [--every 30s] [--all]
 *
 * --since: only the last so many hours or days of it (24h unless said). --every: how often Think takes a turn, by the
 * events' own clock; longer is faster. --all: also what each look said, and what Think wrote.
 */
import { parseArgs } from 'node:util'
import { accountHome } from '../../../lib/accountHome.js'
import type { ChiefMessage, Decision } from '../../types.js'
import { clock, readKept, type Kept } from './kept.js'
import { handles } from '../names.js'
import { stamp } from '../page.js'
import type { Moment, Rehearsal } from './rehearse.js'

const UNITS = { s: 1_000, m: 60_000, h: 60 * 60_000, d: 24 * 60 * 60_000 }
/** "30s", "5m", "6h", "2d". */
export function duration(said: string): number {
  const m = /^(\d+)([smhd])$/.exec(said.trim())
  if (!m) throw new Error(`"${said}" is not a time: write it as 30s, 5m, 6h or 2d.`)
  return Number(m[1]) * UNITS[m[2] as keyof typeof UNITS]
}

const quoted = (text: string, most: number) => {
  const cut = text.trim().length <= most ? text.trim() : `… ${text.trim().slice(-most)}`
  return cut.split('\n').map((l) => `    | ${l}`).join('\n')
}

/** One decision, the message it came from, and what the person wrote to the agent next. */
export function told(d: Decision, kept: Kept): string {
  const said = (id: string, n: number): ChiefMessage | undefined => kept.messages.get(id)?.find((m) => m.n === n)
  const names = handles(kept.agents)
  const agent = kept.agents.find((a) => a.id === d.agent)
  const next = kept.messages.get(d.agent)?.find((m) => m.n > d.message && m.from === 'person')
  const from = [{ agent: d.agent, message: d.message }, ...(d.also ?? [])].map((side) => {
    const m = said(side.agent, side.message)
    return `  from      ${names.get(side.agent)} #${side.message}, ${m ? stamp(m.at) : 'not there'}\n${m ? quoted(m.text, 1200) : ''}`
  })
  return [
    `${stamp(d.t)}  ${d.id}  ${d.kind}  ${names.get(d.agent)}${agent ? ` (${agent.engine} on ${agent.machineName})` : ''}`,
    `  says      ${d.spoken}`,
    `  question  ${d.question} [${d.options.join(' | ')}]`,
    `  picks     ${d.options[d.pick]}: ${d.why}`,
    ...(d.facts.length ? [`  facts     ${d.facts.join(' · ')}`] : []),
    ...from,
    next ? `  then      the person wrote, ${stamp(next.at)}:\n${quoted(next.text, 400)}` : '  then      the person wrote nothing to it',
    `  ended     ${d.how === undefined ? 'still open' : `${d.how}, ${d.called ? stamp(d.called) : ''}`}${d.outcome ? `: ${d.outcome}` : ''}`,
  ].join('\n')
}

export function* steps(from: number, to: number, every: number): Generator<number> {
  for (let at = from + every; at < to + every; at += every) yield at
}

export function summed({ moments, decisions }: Pick<Rehearsal, 'moments' | 'decisions'>, messages: number, agents: number, seconds: number): string {
  const looks = moments.flatMap((m) => m.looks)
  const failed = moments.filter((m) => m.failed).length
  const agreed = [3, 2, 1, 0].map((n) => looks.filter((l) => l.answers.filter((a) => a.bring).length === n).length)
  return `${messages} messages of ${agents} agents, looked at ${looks.length} times in ${seconds} s: ${agreed[0]} that all three looks would bring, ${agreed[1]} two, ${agreed[2]} one, ${agreed[3]} none.`
    + ` ${decisions.length} decisions, ${decisions.filter((d) => d.how === undefined).length} still open.${failed ? ` The session gave no answer at first ${failed} times.` : ''}`
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { since: { type: 'string', default: '24h' }, every: { type: 'string', default: '30s' }, all: { type: 'boolean', default: false } } })
  const folder = positionals[0]?.replace(/^~(?=\/)/, accountHome())
  if (!folder) throw new Error('Name the folder of kept events.')
  const kept = readKept(folder)
  if (!kept.agents.length) throw new Error('No events are kept there.')
  const { rehearse, rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel()
  // Half an hour past the last word, for what was left lying.
  const { to } = clock(kept)
  const start = to - duration(values.since)
  const began = Date.now()
  const names = handles(kept.agents)
  const print = ({ at, looks, reply, failed, opened }: Moment) => {
    if (values.all) {
      console.log(`\n${stamp(at)}${failed ? `  the session gave no answer at first: ${failed}` : ''}`)
      for (const { agent, answers } of looks) console.log(`  ${names.get(agent)}: ${answers.filter((a) => a.bring).length} of ${answers.length} would bring it\n${answers.map((a) => `    ${a.bring ? 'yes' : 'no '}  ${a.why}`).join('\n')}`)
      if (reply) console.log(reply.trim().split('\n').map((l) => `    > ${l}`).join('\n'))
    }
    for (const d of opened) console.log(`\n${told(d, kept)}`)
  }
  const done = await rehearse({ kept, start, times: steps(start, to + 31 * 60_000, duration(values.every)), model, log: () => {}, told: print })
  const within = [...kept.messages.values()].map((said) => said.filter((m) => Date.parse(m.at) > start).length).filter(Boolean)
  console.log(`\nHow each stands at the end\n${done.decisions.map((d) => `  ${d.id}  ${d.how ?? 'open'}  ${d.spoken}`).join('\n') || '  none was opened'}`)
  console.log(`\nThe page at the end\n${done.page || 'empty'}`)
  console.log(summed(done, within.reduce((a, b) => a + b, 0), within.length, Math.round((Date.now() - began) / 1000)))
}

if (process.argv[1] && /[\\/]replay\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
