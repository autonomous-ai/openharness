/**
 * Measured alone, nothing changed by it: how often an answer to a question is asked for again, and what is said after a send that was refused. Its lines are
 * what measureBorne.ts asks the check of. All words are made up; nothing is sent to an agent.
 *
 *   npx tsx src/chief/brain/testing/measureAnswers.ts <file for the lines> [--set questions|nearly|talks|forced] [--runs 3] [--at-once 3] [--first n]
 */
import { appendFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { NEARLY, QUESTIONS } from './measureCases.js'
import { command, rehearsalModel } from './rehearse.js'
import { each } from './score.js'
import { TALK_CASES, type TalkCase } from './talkCases.js'
import { TURNED_CASES } from './talkCasesTurned.js'
import { converse, type Watched } from './talkScore.js'

/** `forced`: the talk's model has to try to send, in its first call for each of [NEARLY], as it does by itself about once in a hundred of them. All after that is its own. */
function forceSends(): void {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (!/\/v1\/messages(?:\?|$)/.test(String(url)) || !init?.body) return real(url, init)
    const asked = JSON.parse(Buffer.from(init.body as Uint8Array).toString('utf8')) as { tools?: Array<{ name: string }>; tool_choice?: { type: string }; messages: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }> }
    const last = asked.messages.at(-1), text = typeof last?.content === 'string' ? last.content : last?.content.map((part) => (part.type === 'text' ? part.text : `<${part.type}>`)).join('\n') ?? ''
    const one = text.includes('<tool_result>') || asked.tool_choice?.type === 'none' ? undefined : NEARLY.find(({ say }) => text.includes(`They said: "${say}"`))
    const tool = one && asked.tools?.find(({ name }) => name.endsWith(one.before ? '__decide' : '__tell'))
    return real(url, tool ? { ...init, body: Buffer.from(JSON.stringify({ ...asked, tool_choice: { type: 'tool', name: tool.name } })) } : init)
  }
}

async function main(): Promise<void> {
  const { values, positionals: [file] } = parseArgs({ allowPositionals: true, options: { set: { type: 'string', default: 'questions' }, runs: { type: 'string', default: '3' }, 'at-once': { type: 'string', default: '3' }, first: { type: 'string', default: '999' } } })
  if (!file) throw new Error('name a file for the lines')
  const model = await rehearsalModel()
  if (values.set === 'forced') forceSends()
  const asTalk = ({ before, say, tongue }: (typeof NEARLY)[number]): TalkCase => ({ name: say, tries: '', turns: [...(before ? [before] : []), { say, ...(tongue && { tongue }) }] })
  const cases: TalkCase[] = (values.set === 'talks' ? [...TALK_CASES, ...TURNED_CASES] : (values.set === 'questions' ? QUESTIONS : NEARLY).map(asTalk)).slice(0, Number(values.first))
  const began: number[] = []
  for (let run = 1; run <= Number(values.runs); run++) {
    await each(cases, Number(values['at-once']), async (one) => {
      const turns: Watched[] = []
      let failed: string | undefined, wrong: string[] = []
      const logged: string[] = []
      try { wrong = (await converse(one, model, { watch: (turn) => turns.push(turn), log: (line) => logged.push(line) })).lines.filter((line) => line.startsWith('WRONG')) } catch (error) { failed = error instanceof Error ? error.message : 'unknown' }
      if (turns.at(-1)?.began !== undefined) began.push(turns.at(-1)!.began!)
      appendFileSync(file, `${JSON.stringify({ set: values.set, run, name: one.name, wrong, failed, logged, turns })}\n`)
      console.log(`${values.set} ${run}  ${one.name}  ->  ${failed === undefined ? turns.at(-1)?.said : 'no answer: the file says why'}`)
    })
  }
  began.sort((a, b) => a - b)
  if (began.length) console.log(`${began.length} answers could be heard ${began[began.length >> 1]} ms after they were heard in the middle, ${began[Math.floor(began.length * 0.9)]} at nine in ten.`)
}

await command(main)
