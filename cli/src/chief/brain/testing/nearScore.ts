/**
 * Whether a name that was heard as something else is found, and a word of its own is left alone, on the real model: every case of nearCases.ts through both, the sound and the question.
 *   npx tsx src/chief/brain/testing/nearScore.ts [--all] [--english] [--unseen]
 */
import { parseArgs } from 'node:util'
import { mentioned, SURE } from '../names.js'
import { barOf, nameOdds, nearIn } from '../nearName.js'
import { FakeReader } from './fakes.js'
import { NEAR_AGENTS, NEAR_CASES, NEAR_ENGLISH, NEAR_ENGLISH_UNSEEN, NEAR_UNSEEN, type NearCase } from './nearCases.js'

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false }, english: { type: 'boolean', default: false }, unseen: { type: 'boolean', default: false } } })
  const cases = values.english ? (values.unseen ? NEAR_ENGLISH_UNSEEN : NEAR_ENGLISH) : values.unseen ? NEAR_UNSEEN : NEAR_CASES
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, reader = new FakeReader(), took: number[] = []
  for (const name of NEAR_AGENTS) reader.add(name)
  const read = await Promise.all(cases.map(async (one: NearCase) => {
    const near = nearIn(reader.agents(), one.heard), names = near?.agents.map((id) => reader.agent(id)!.name) ?? [], since = Date.now()
    const odds = near && await nameOdds({ ...near, names }, access, new AbortController().signal).catch(() => undefined)
    if (odds !== undefined) took.push(Date.now() - since)
    // One that code knows for the name already needs no question.
    const known = mentioned(reader.agents(), one.heard, () => true).filter(({ score }) => score >= SURE).map(({ agent }) => agent.name)
    const asked = known.length ? known : odds !== undefined && odds >= barOf(near!) ? names : []
    return { one, near, names, odds, isRight: one.is ? asked.includes(one.is) : !asked.length }
  }))
  for (const { one, near, names, odds, isRight } of read) if (values.all || !isRight) console.log(`${isRight ? 'right' : 'WRONG'}  ${one.is ?? 'a word'}  "${one.heard}"  ${near ? `"${near.word}" -> ${names.join(', ')} ${odds?.toFixed(2) ?? 'no word in time'}` : 'nothing near, or known'}`)
  const said = read.filter(({ one }) => one.is), plain = read.filter(({ one }) => !one.is), right = (some: typeof read): string => `${some.filter((one) => one.isRight).length} of ${some.length}`
  took.sort((a, b) => a - b)
  console.log(`names asked for: ${right(said)}. Words left alone: ${right(plain)}, ${plain.filter(({ near }) => near).length} of them by the model. ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten.`)
}

if (process.argv[1] && /[\\/]nearScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
