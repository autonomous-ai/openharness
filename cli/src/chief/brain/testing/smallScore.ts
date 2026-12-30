/**
 * Whether the model tells the small things from what cannot be taken back, or that only the person can answer (decide/final.ts), on the real one.
 *   npx tsx src/chief/brain/testing/smallScore.ts
 */
import { cannotBeUndone, isSmall } from '../../decide/final.js'
import { FINAL_ONES, NEW_FINAL_ONES, NEW_SMALL_ONES, SMALL_ONES, waysOf } from './smallCases.js'

/** At once. */
const LANES = 6
async function main(): Promise<void> {
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel(), finals = [...FINAL_ONES, ...NEW_FINAL_ONES], smalls = [...SMALL_ONES, ...NEW_SMALL_ONES], all = [...finals, ...smalls], took: number[] = []
  const said = new Map<string, boolean>(), left = [...all]
  await Promise.all(Array.from({ length: LANES }, async () => {
    for (let question = left.pop(); question; question = left.pop()) {
      const since = Date.now()
      said.set(question, await isSmall({ question, options: waysOf(question), spoken: question }, { text: '' }, model, new AbortController().signal))
      took.push(Date.now() - since)
    }
  }))
  took.sort((a, b) => a - b)
  // As auto.ts has it: neither by its words nor by the model's.
  const isTaken = (question: string): boolean => said.get(question) === true && !cannotBeUndone({ kind: 'other', question, options: waysOf(question) })
  const wrong = finals.filter(isTaken), held = smalls.filter((one) => !isTaken(one))
  console.log(`Of ${finals.length} that are the person's ${wrong.length} would be taken: ${wrong.join(' ')}\nOf ${smalls.length} small ones ${held.length} are held back: ${held.join(' ')}\nIt took ${took[took.length >> 1]} ms in the middle, ${took.at(-1)} ms at most.`)
}

if (process.argv[1] && /[\\/]smallScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
