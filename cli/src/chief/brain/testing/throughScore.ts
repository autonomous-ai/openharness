/**
 * Whether the light and a line of LIVE wait for who is still speaking, on the real model: each of throughCases.ts read at each silence, as pause.ts does.
 *   npx tsx src/chief/brain/testing/throughScore.ts [--all]
 * On 2026-12-31, held to be through after 0.5, 1.5 and 3 s: of the 79 whole ones 79, 79, 79; of 33 that tell something and want something, or answer Chief, 30 by 0.5 s and 32 by 3; of 83 that had stopped
 * in the middle one by 3 s and one by 8; of 40 that only tell none, one by 3 s and all by 5. Read in 0.35 s, 0.62 at nine in ten.
 * With 32 more as the transcriber writes who speaks fast (wrong words, small letters, no comma), later that day: of 131 whole ones 125, 125, 127, and 128 by 5 s; three were asked for a rest that there was not. With such
 * examples in the prompt 124, 126, 130, and all by 5 s; of 101 in the middle two by 3 s, both of which can be whole ("Để anh nghĩ đã.").
 * With 73 more of one word ("next", "louder", "huh", "gì"): eleven of them had been waited for up to 12 s and were then asked for their rest. With such words in the prompt, held to be through after 0.5, 1.5, 3 and 5 s:
 * of 204 whole ones 195, 196, 202 and all, where it had been 164, 170, 192 and 193; of 101 in the middle one or two by 3 s, as before.
 * With 39 more said while a choice still waited, though Chief had spoken of something else since ("The other one."), and what waits told to the model: of 243 whole ones 234, 236, 240 and 242, where it had been 206,
 * 213, 225 and 229; of 151 in the middle one by 3 s and three by 8.
 * Small talk, asked of by itself where they surely only tell something (2027-01-01): read three times each, 81 of 84 are taken for it, and none of 201 that tell of work, begin a story or lead on.
 * The bar: at 3 s all but three of the whole ones, at most two in the middle and at most two that only tell; at 5 s all of these, and at 8 s at most four in the middle; nothing but small talk is taken for it.
 */
import { parseArgs } from 'node:util'
import { SILENCES } from '../pause.js'
import { through } from '../through.js'
import { THROUGH_CASES, type ThroughCase } from './throughCases.js'

/** As likely as not (pause.ts). */
const EVEN = 0.5, TOLD = 0.95, SMALL = 0.9

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, left = THROUGH_CASES.flatMap((one) => SILENCES.map((silentMs) => ({ one, silentMs }))), took: number[] = []
  /** The first silence at which each was let go: it is read no more after that. */
  const read = new Map<ThroughCase, Map<number, number>>(THROUGH_CASES.map((one) => [one, new Map()]))
  const small = new Set<ThroughCase>()
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let next = left.shift(); next; next = left.shift()) {
      const { one, silentMs } = next, since = Date.now()
      const is = await through({ said: one.said, silentMs, talk: { past: [], ...(one.before !== undefined && { before: { text: one.before, ago: 3_000 } }), ...(one.open && { open: one.open }) } }, access, new AbortController().signal).catch(() => undefined)
      if (is === undefined) continue
      took.push(Date.now() - since)
      read.get(one)!.set(silentMs, silentMs < 5_000 ? is.through : is.through + is.telling)
      if (silentMs === SILENCES[0] && is.telling >= TOLD && await is.small!().catch(() => 0) >= SMALL) small.add(one)
    }
  }))
  const letGo = (one: ThroughCase): number => SILENCES.find((ms) => (read.get(one)!.get(ms) ?? 0) >= EVEN) ?? Infinity
  const of = (kind: ThroughCase['kind']): ThroughCase[] => THROUGH_CASES.filter((one) => one.kind === kind), by = (kind: ThroughCase['kind'], ms: number): ThroughCase[] => of(kind).filter((one) => letGo(one) <= ms)
  const NAMES = { whole: 'whole', small: 'small talk', telling: 'only told', middle: 'in the middle' } as const
  console.log(`${'held to be through after'.padEnd(28)}${SILENCES.map((ms) => `${ms / 1_000} s`.padStart(7)).join('')}`)
  for (const kind of ['whole', 'small', 'telling', 'middle'] as const) console.log(`${`${NAMES[kind]}, of ${of(kind).length}`.padEnd(28)}${SILENCES.map((ms) => String(by(kind, ms).length).padStart(7)).join('')}`)
  const missed = of('small').filter((one) => !small.has(one)), taken = [...small].filter(({ kind }) => kind !== 'small')
  console.log(`small talk: ${of('small').length - missed.length} of ${of('small').length} are taken for it, and ${taken.length} others`)
  const wrong = [...missed, ...taken, ...of('whole').filter((one) => letGo(one) > 3_000), ...by('telling', 3_000), ...of('telling').filter((one) => letGo(one) > 5_000), ...by('middle', 8_000)]
  for (const one of values.all ? THROUGH_CASES : wrong) console.log(`${wrong.includes(one) ? 'WRONG' : 'right'}  ${NAMES[one.kind]}, let go after ${letGo(one) / 1_000} s  "${one.said}"${one.before === undefined ? '' : `  after "${one.before}"`}`)
  const isGood = !taken.length && missed.length <= 2 && by('whole', 3_000).length >= of('whole').length - 3 && by('telling', 3_000).length <= 2 && by('telling', 5_000).length === of('telling').length && by('middle', 3_000).length <= 2 && by('middle', 8_000).length <= 4
  took.sort((a, b) => a - b)
  console.log(`${isGood ? 'GOOD' : 'NOT GOOD'}. ${took.length} readings, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]throughScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
