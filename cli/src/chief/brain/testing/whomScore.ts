/**
 * The ears on the real model: for whom it takes each of whomCases.ts, and what the talk would make of that, by how loud it was; and how many of the orders of
 * orderCases.ts it holds, with nobody about and with others.
 *   npx tsx src/chief/brain/testing/whomScore.ts [--all] [--alone]
 * With --alone the judge is told that nobody else was heard in the talk, as at home.
 */
import { parseArgs } from 'node:util'
import { nearer, toWhom } from '../toWhom.js'
import { ORDER_CASES } from './orderCases.js'
import { NAMED_AGENTS, NAMED_CASES, WHOM_CASES } from './whomCases.js'

const OF = ['theirs', 'others', 'chiefs'] as const
/** So many dB under theirs: at the same desk, at the next one, across the office. */
const UNDER = [0, 6, 12]
const AT_ONCE = 12
/** Whose agents those are: none that the other Chief speaks of there. */
const AGENTS = ['Shelf', 'Ferry times', 'Menu photos', 'Newsletter', 'Price page', 'Docs']
/** What others said in the last minute, for the orders. */
const ROOM = { en: ['Did you see the game last night?', 'No, I was asleep by nine.', 'We should book the big table for Friday.'], vi: ['Trưa nay ăn gì?', 'Bún chả đi.', 'Chiều họp lúc mấy giờ?'] }

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false }, alone: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, took: number[] = [], read: Array<{ of: (typeof OF)[number]; heard: string; said: string; odds: number | undefined }> = []
  const left = OF.flatMap((of) => [...WHOM_CASES.map((one) => ({ ...one, agents: AGENTS })), ...NAMED_CASES.map((one) => ({ ...one, agents: NAMED_AGENTS }))].flatMap(({ heard: earlier, said, ago, agents, [of]: all }) => all.map((heard) => ({ of, earlier, said, ago, agents, heard }))))
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let next = left.shift(); next; next = left.shift()) {
      const { of, earlier, said, ago, agents, heard } = next, since = Date.now()
      const odds = await toWhom({ heard, past: [{ heard: earlier, said }], before: { text: said, ago: ago * 1_000 }, agents, ...(values.alone && { isAlone: true as const }) }, access, new AbortController().signal)
      took.push(Date.now() - since)
      read.push({ of, heard, said, odds })
    }
  }))
  for (const of of OF) {
    const these = read.filter((one) => one.of === of), none = these.filter(({ odds }) => odds === undefined).length
    const isWrong = (odds: number): boolean => odds >= 0 !== (of === 'theirs')
    for (const { heard, said, odds } of these) if (odds !== undefined && (values.all || isWrong(odds))) console.log(`${isWrong(odds) ? 'WRONG' : 'right'}  ${of}  ${odds < 0 ? '' : '+'}${odds.toFixed(1)}  "${heard}", after "${said}"`)
    // Where another Chief stands, what else was heard there speaks for neither (toWhom.ts `lean`).
    const answered = UNDER.map((under) => these.filter(({ odds }) => odds !== undefined && odds + nearer(-under, [0, 0, 0, 0, 0]) >= 0).length)
    console.log(`${of}: ${these.filter(({ odds }) => odds !== undefined && !isWrong(odds)).length} of ${these.length} told as they are${none ? `, ${none} without an answer` : ''}. Chief would answer ${of === 'theirs' ? answered[0] : answered.map((one, i) => `${one} at ${UNDER[i]} dB under theirs`).join(', ')}.\n`)
  }
  for (const isLively of [false, true]) {
    const orders = ORDER_CASES.filter(({ means }) => means !== null), all = [...orders], odds: Array<{ said: string; odds: number | undefined }> = []
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let next = all.shift(); next; next = all.shift()) {
        const { said, talk, tongue, agents } = next, past: Array<{ heard: string; said: string }> = []
        for (const line of talk) {
          if ('they' in line) past.push({ heard: line.they, said: '' })
          else if (past.at(-1)?.said === '') past.at(-1)!.said = line.chief
          else past.push({ heard: '', said: line.chief })
        }
        const last = past.at(-1)?.said, since = Date.now()
        odds.push({ said, odds: await toWhom({ heard: said, past, ...(last && { before: { text: last, ago: 6_000 } }), ...(isLively && { room: ROOM[tongue] }), agents: agents.map(({ name }) => name) }, access, new AbortController().signal) })
        took.push(Date.now() - since)
      }
    }))
    const held = odds.filter((one) => one.odds !== undefined && one.odds < 0), none = odds.filter((one) => one.odds === undefined).length
    for (const one of values.all ? odds : held) console.log(`${held.includes(one) ? 'WRONG' : 'right'}  orders  ${one.odds?.toFixed(1)}  "${one.said}"`)
    console.log(`orders, ${isLively ? 'others heard in the last minute' : 'nobody about'}: ${held.length} of ${orders.length} held${none ? `, ${none} without an answer` : ''}.`)
  }
  took.sort((a, b) => a - b)
  console.log(`It took ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]whomScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
