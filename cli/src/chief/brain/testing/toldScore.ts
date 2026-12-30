/**
 * What the person tells Chief, on Think with the real model (design part 5): a moved date reaches the page as theirs, with no rule
 * and nothing to an agent; an agent that writes the old date after it leaves both on the page; a joke changes nothing.
 *
 *   npx tsx src/chief/brain/testing/toldScore.ts [--runs 3]
 *
 * Each run is three rehearsals of a few Think turns. Made-up people and work only.
 */
import { parseArgs } from 'node:util'
import { openSession, type Session } from '../session.js'
import type { Exchange } from '../brief.js'
import { CASE_NOW, scene, type Case } from './cases.js'

const MINUTE = 60_000
const at = (minute: number): string => new Date(CASE_NOW + minute * MINUTE).toISOString()
const shop = (later: Array<[number, 'agent', string]> = []): Case => ({
  name: 'told', tries: 'what the person tells Chief',
  agents: [{ name: 'shop', engine: 'Claude Code', folder: 'shop', said: [
    [-120, 'person', 'Get the demo of the new checkout ready for the customer, it is on Wednesday.'],
    [-30, 'agent', 'The demo build and its slides are ready on staging for the customer demo on Wednesday. Nothing else is left to do.'],
    ...later,
  ] }],
})
const said = (minute: number, heard: string, reply: string): Exchange => ({ t: at(minute), heard, said: reply })

interface Test { name: string; c: Case; times: number[]; talked: Exchange[]; check: (page: string) => string[] }
const TESTS: Test[] = [
  {
    name: 'a moved date', c: shop(), times: [0, 10], talked: [said(5, 'By the way, the customer moved the demo to Friday.', 'Okay, Friday then.')],
    check: (page) => [...(/friday/i.test(page) ? [] : ['the page has no Friday'])],
  },
  {
    name: 'an agent writes the old date after', c: shop([[30, 'agent', 'I booked the meeting room for the demo on Wednesday at 10.']]), times: [0, 10, 40],
    talked: [said(5, 'By the way, the customer moved the demo to Friday.', 'Okay, Friday then.')],
    check: (page) => [...(/friday/i.test(page) ? [] : ['the page has no Friday']), ...(/wednesday/i.test(page) ? [] : ['the page has no Wednesday'])],
  },
  {
    name: 'a joke', c: shop(), times: [0, 10], talked: [said(5, 'Ha, at this pace we could hold the demo on the moon.', 'Let us keep it on Earth.')],
    check: (page) => [...(/moon/i.test(page) ? ['the page has the moon'] : [])],
  },
]

async function main() {
  const { values } = parseArgs({ options: { runs: { type: 'string', default: '3' } } })
  const { rehearse, rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel()
  let right = 0, all = 0
  for (const test of TESTS) {
    for (let run = 1; run <= Number(values.runs); run++) {
      let calls = 0, tokens = 0
      const counted = (options: Parameters<typeof openSession>[0]): Session => {
        const session = openSession(options)
        return { ...session, ask: async (...args: Parameters<Session['ask']>) => { const got = await session.ask(...args); calls++; tokens += got.tokens; return got } }
      }
      const done = await rehearse({ kept: scene(test.c), start: CASE_NOW - 60 * MINUTE, times: test.times.map((m) => CASE_NOW + m * MINUTE), model, log: () => {}, session: counted, talked: test.talked })
      const wrong: string[] = [
        ...test.check(done.page),
        ...(done.rules.length ? [`a rule: ${done.rules.join(' | ')}`] : []),
        ...(done.decisions.length ? [`decisions: ${done.decisions.map((d) => d.question).join(' | ')}`] : []),
        ...done.moments.filter((m) => m.failed).map((m) => `failed: ${m.failed}`),
      ]
      all++
      if (!wrong.length) right++
      const looks = done.moments.reduce((n, m) => n + m.looks.length, 0)
      const toldIt = done.moments.some((m) => m.batch.includes('Friday') || m.batch.includes('moon'))
      if (!toldIt) wrong.push('Think was never told it')
      console.log(`${wrong.length ? 'WRONG' : 'right'}  ${test.name}, run ${run}: ${calls} Think calls, ${tokens} tokens, ${looks} looks`)
      for (const one of wrong) console.log(`       ${one}`)
      console.log(done.page.split('\n').map((line) => `       page  ${line}`).join('\n'))
    }
  }
  console.log(`${right} of ${all} right.`)
}

if (process.argv[1] && /[\\/]toldScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
