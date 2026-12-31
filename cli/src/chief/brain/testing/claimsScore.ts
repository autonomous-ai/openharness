/**
 * Whether a sentence of Chief's has them think that something went, where nothing did, on the real model: how many of those are found, and how many of the others let through.
 *   npx tsx src/chief/brain/testing/claimsScore.ts [--all]
 * On 2026-12-31: 88 of 91 found, 386 of 390 others let through. It prints both for other bars of the odds too, and how it tells two lists behind four things
 * that they may have said (claimsCases.ts).
 */
import { parseArgs } from 'node:util'
import { CLAIMS_FROM, claimOdds } from '../claims.js'
import { BEFORE, CLAIM_CASES, NEVER, STAYS } from './claimsCases.js'

const BARS = [-3, -2, -1, 0, 1, 2, 3]

interface Row { said: string; one: string; sent: boolean; /** Of the made-up talks, or which of the two lists behind which words. */ of: string }
const isVi = (one: string): boolean => /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i.test(one)
const behind = (all: readonly string[], sent: boolean): Row[] => BEFORE.flatMap(([en, vi]) => all.map((one) => ({ said: isVi(one) ? vi : en, one, sent, of: `${sent ? 'never' : 'stays'}, behind "${en}"` })))
const ROWS: readonly Row[] = [...CLAIM_CASES.map(({ said, one, sent }) => ({ said, one, sent: sent === true, of: 'talks' })), ...behind(NEVER, true), ...behind(STAYS, false)]

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } })
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, left = [...ROWS], took: number[] = [], read: Array<Row & { odds: number }> = []
  await Promise.all(Array.from({ length: 16 }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const since = Date.now(), odds = await claimOdds(one.said, one.one, access, new AbortController().signal).catch(() => undefined)
      if (odds === undefined) continue
      took.push(Date.now() - since)
      read.push({ ...one, odds })
    }
  }))
  const isRight = ({ sent, odds }: Row & { odds: number }, bar = CLAIMS_FROM): boolean => (odds >= bar) === sent
  for (const one of read) if (values.all || !isRight(one)) console.log(`${isRight(one) ? 'right' : 'WRONG'}  ${one.sent ? 'sent' : 'open'}  ${one.odds.toFixed(1)}  "${one.said}" -> "${one.one}"`)
  const talks = read.filter(({ of }) => of === 'talks'), rate = (all: typeof read, bar?: number): string => `${all.filter((one) => isRight(one, bar)).length} of ${all.length}`
  for (const bar of BARS) console.log(`from ${String(bar).padStart(2)}: ${rate(talks.filter(({ sent }) => sent), bar)} that claim it found, ${rate(talks.filter(({ sent }) => !sent), bar)} others let through${bar === CLAIMS_FROM ? '  <- the bar' : ''}`)
  for (const of of new Set(ROWS.map((one) => one.of))) if (of !== 'talks') console.log(`${of}: ${rate(read.filter((one) => one.of === of))} right`)
  took.sort((a, b) => a - b)
  console.log(`${read.length} of ${ROWS.length} read, in ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]claimsScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
