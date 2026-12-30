/**
 * Whether the model tells the small things from what cannot be taken back (decide/final.ts), on the real one, and what is left with both, its word and the list.
 *   npx tsx src/chief/brain/testing/smallScore.ts
 */
import { cannotBeUndone, isSmall } from '../../decide/final.js'
import { FINAL_ONES, SMALL_ONES, waysOf } from './smallCases.js'

/** At once. */
const LANES = 6
async function main(): Promise<void> {
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), all = [...FINAL_ONES.map((question) => ({ question, isFinal: true })), ...SMALL_ONES.map((question) => ({ question, isFinal: false }))], took: number[] = []
  const said = new Map<string, boolean>(), left = [...all]
  await Promise.all(Array.from({ length: LANES }, async () => {
    for (let one = left.pop(); one; one = left.pop()) {
      const since = Date.now(), { question } = one
      said.set(question, await isSmall({ question, options: waysOf(question), spoken: question }, '', model, new AbortController().signal))
      took.push(Date.now() - since)
    }
  }))
  took.sort((a, b) => a - b)
  const byWords = (question: string): boolean => cannotBeUndone({ kind: 'other', question, options: waysOf(question) })
  const wrong = FINAL_ONES.filter((one) => said.get(one)), held = SMALL_ONES.filter((one) => !said.get(one)), both = wrong.filter((one) => !byWords(one)), free = SMALL_ONES.filter((one) => said.get(one) && !byWords(one))
  console.log(`Of ${FINAL_ONES.length} that cannot be taken back the model calls ${wrong.length} small:\n  ${wrong.join('\n  ')}\nWith the list as well ${both.length} would be taken:\n  ${both.join('\n  ')}\n`)
  console.log(`Of ${SMALL_ONES.length} small ones the model holds back ${held.length}:\n  ${held.join('\n  ')}\nWith the list as well ${free.length} are Chief's to take. It took ${took[took.length >> 1]} ms in the middle, ${took.at(-1)} ms at most.`)
}

if (process.argv[1] && /[\\/]smallScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
