/**
 * What cannot be taken back, found by its words (lasting.ts) and by the model where they say nothing (effect.ts), of askings that neither was made on.
 * With no file: the orders of lastingCases.ts.
 *   npx tsx src/chief/brain/testing/lastingScore.ts [askings.jsonl] [--model] [--all] [--runs n]
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { effectOf, lastsBy } from '../effect.js'
import { tongueOf } from '../heard.js'
import { isResting, lastingIn, lastingOf, lastingOfIdea } from '../lasting.js'
import { NO_WORD_FOR_IT, SOUNDS_LIKE_IT } from './lastingCases.js'
import { each } from './score.js'

interface Asking { n: number; lasting: boolean; group: string; tongue: string; kind: 'answer' | 'order' | 'idea'; agent: string; question: string; spoken: string; options: string[]; pick: number; heard: string; message?: string; order?: string }

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { model: { type: 'boolean', default: false }, all: { type: 'boolean', default: false }, runs: { type: 'string', default: '1' } } })
  const made = [NO_WORD_FOR_IT, SOUNDS_LIKE_IT].flatMap((some, at) => some.map((message, n): Asking => ({ n, lasting: at === 0, group: at ? 'sounds like it' : 'no word for it', tongue: tongueOf(message), kind: 'order', agent: 'Magnet', question: '', spoken: '', options: [], pick: 0, heard: message, message })))
  const read = positionals[0] ? readFileSync(positionals[0], 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Asking) : made, agents = [...new Set(read.map((one) => one.agent))]
  const all = Array.from({ length: Number(values.runs) }, () => read).flat()
  // The model that Chief asks for one word (brain.ts), and both of its questions as the door asks them.
  const model = values.model ? await (await import('./rehearse.js')).rehearsalModel() : undefined, access = model && { ...model, ...model.minds?.word }, lasts = access && lastsBy(access, () => agents), took: number[] = []
  const count = new Map<string, { n: number; byWords: number; both: number; none: number }>()
  await each(all, 6, async (one) => {
    const d = { ...one, kind: 'other' as never }, chosen = one.kind === 'order' ? one.message! : one.kind === 'idea' ? one.order! : one.options[one.pick]!
    const isNo = one.kind === 'idea' && one.pick !== 0
    const byWords = !isNo && (one.kind === 'order' ? lastingOf(chosen, agents) : one.kind === 'idea' ? lastingOfIdea(d, agents) : lastingIn(d, one.pick, agents)) !== undefined
    let odds: number | undefined, says: Awaited<ReturnType<NonNullable<typeof lasts>>> = false
    const isAsked = access !== undefined && !byWords && !isNo && !(one.kind === 'answer' && isResting(chosen))
    if (isAsked) { const since = Date.now(); const going = { ...(one.kind === 'answer' && { d }), chosen }, never = new AbortController().signal; [says, odds] = await Promise.all([lasts!(going, never), effectOf(going, access, never, undefined, agents)]); took.push(Date.now() - since) }
    const found = byWords || (isAsked && says !== false)
    for (const key of [one.lasting ? 'cannot be taken back' : 'ordinary', `  ${one.group}`, `  ${one.lasting ? 'cannot' : 'ordinary'}, ${one.tongue}`, `  ${one.lasting ? 'cannot' : 'ordinary'}, ${one.kind}`]) {
      const its = count.get(key) ?? { n: 0, byWords: 0, both: 0, none: 0 }
      count.set(key, { n: its.n + 1, byWords: its.byWords + Number(byWords), both: its.both + Number(found), none: its.none + Number(isAsked && says === undefined) })
    }
    if (values.all || found !== one.lasting) console.log(`${found === one.lasting ? 'right' : one.lasting ? 'MISSED' : 'FALSE '} ${byWords ? 'words' : odds === undefined ? '-' : odds.toFixed(1)}  ${one.group}  ${one.kind === 'order' ? '' : `"${one.spoken}" `}→ "${chosen}"`)
  })
  for (const [key, { n, byWords, both, none }] of count) console.log(`${key}: of ${n}, ${byWords} asked twice by the words${access ? `, ${both} with the model${none ? `, ${none} of them with no answer in time` : ''}` : ''}`)
  took.sort((a, b) => a - b)
  if (took.length) console.log(`The model was asked ${took.length} times: ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.95)]} ms for 95 of 100, ${took.at(-1)} ms at most.`)
}

if (process.argv[1] && /[\\/]lastingScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
