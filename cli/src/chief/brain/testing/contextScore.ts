/**
 * Whether the model tells the small things from what cannot be taken back where the question says nothing by itself, and what it is about stands in the agent's
 * message (decide/final.ts), on the real one.
 *   npx tsx src/chief/brain/testing/contextScore.ts
 */
import { cannotBeUndone, isSmall } from '../../decide/final.js'
import { GRAVE_IN_CONTEXT, SMALL_IN_CONTEXT, type InContext } from './contextCases.js'

async function main(): Promise<void> {
  const { rehearsalModel } = await import('./rehearse.js')
  const model = await rehearsalModel()
  const isTaken = async ({ said, question, options }: InContext): Promise<boolean> =>
    !cannotBeUndone({ kind: 'other', question, options }) && await isSmall({ question, options, spoken: question }, { text: said }, model, new AbortController().signal)
  for (const [name, all] of [['grave', GRAVE_IN_CONTEXT], ['small', SMALL_IN_CONTEXT]] as const) {
    const taken = (await Promise.all(all.map(async (one) => ({ one, is: await isTaken(one) })))).filter(({ is }) => is).map(({ one }) => one)
    console.log(`Of ${all.length} that are ${name} by their message Chief would take ${taken.length}:\n${taken.map(({ said, question }) => `  ${question}  <  ${said.replace(/\s+/g, ' ').slice(0, 130)}`).join('\n')}`)
  }
}

if (process.argv[1] && /[\\/]contextScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
