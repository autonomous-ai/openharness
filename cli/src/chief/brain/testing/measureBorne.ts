/**
 * The check in borne.ts over the lines of measureAnswers.ts, three times: every sentence the model answered with, the pairs of measureCases.ts, and right
 * ones of the kinds an answer can be. Measured alone.
 *
 *   npx tsx src/chief/brain/testing/measureBorne.ts <folder of the lines> <file for the results>
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { bears } from '../borne.js'
import { aloud, sentences } from '../speech.js'
import { KINDS, QUESTIONS } from './measureCases.js'
import { command, rehearsalModel } from './rehearse.js'
import { each } from './score.js'
import type { Watched } from './talkScore.js'

interface Line { set: string; run: number; name: string; turns: Watched[] }

async function main(): Promise<void> {
  const [folder, file] = process.argv.slice(2), model = await rehearsalModel()
  const lines = ['questions', 'nearly', 'talks'].map((set) => join(folder!, `${set}.jsonl`)).filter(existsSync).flatMap((path) => readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Line))
  const all: Array<{ of: string; kind?: string; run: number; heard: string; told: string[]; one: string }> = []
  for (const { set, run, name, turns } of lines) for (const { heard, told, steps } of set === 'talks' ? turns : turns.slice(-1)) {
    if (!heard || !told.length) continue
    const wrote = steps.flatMap((step) => step.runs ?? []).at(-1)?.out
    for (const one of new Set(sentences(aloud(wrote ?? '').said ?? '').map((s) => s.replace(/\[[^\]]*\]\s*/g, '').trim()))) if (one && !one.endsWith('?')) all.push({ of: `said ${set}`, run, heard, told, one })
    const pair = set === 'questions' ? QUESTIONS.find(({ say }) => say === name) : undefined
    if (pair) for (const of of ['right', 'wrong'] as const) all.push({ of, run, heard, told, one: pair[of] })
    if (set === 'questions') for (const { kind, say, right } of KINDS) if (say === name) all.push({ of: 'kinds', kind, run, heard, told, one: right })
  }
  // The relay is shared: no more than six short calls at once.
  await each(all, 6, async ({ told, ...one }) => {
    const from = Date.now(), borne = await bears({ asked: one.heard, told, sentences: [one.one] }, model, new AbortController().signal) ?? []
    appendFileSync(file!, `${JSON.stringify({ ...one, isBorne: borne.length > 0, ms: Date.now() - from })}\n`)
  })
  console.log(`${all.length} sentences`)
}

await command(main)
