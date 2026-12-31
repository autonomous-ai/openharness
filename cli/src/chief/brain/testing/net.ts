/**
 * The net: every sentence of netWords.ts said to Chief in six situations, and a yes, a no or an order behind each. No model and no gate: it says
 * what went to whom, and lists what looks like a word that nobody meant, by kind, to be read by eye. Made-up words only.
 *
 *   npx tsx src/chief/brain/testing/net.ts --out <file> [--against <file of an earlier commit>] [--only <words in the sentence>] [--workers 12]
 *
 * Where code leaves a sentence to the model, a stand-in answers, in two ways: `idle` does nothing with it, `eager` takes each one for a yes to what
 * is before them. Whom words are for it knows: what is said to somebody else (`aside`, `noise`) is the room's. All of it is heard equally loud.
 */
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { Book } from '../../shared/book.js'
import type { Decision } from '../../types.js'
import { openDecisions } from '../decisions.js'
import { openDelivery } from '../deliver.js'
import { openNotes } from '../notes.js'
import type { Session } from '../session.js'
import { openTalk } from '../talk.js'
import { FakeDevices, FakeReader, folder, lastsByWords } from './fakes.js'
import { suiteWorkers } from '../../../testing/suiteWorkers.js'
import { netWords, type Said, type Tongue } from './netWords.js'

/** What is before them: nothing; Docs' question; that with Mail's behind it; Docs' question of three; an idea of Chief's; Docs' question, answered. */
const SITUATIONS = ['nothing', 'question', 'two', 'choice', 'idea', 'sent'] as const
type Situation = typeof SITUATIONS[number]
const BEHIND = {
  en: { yes: 'Yes.', no: 'No.', order: 'Tell Shop to use the short title.' },
  vi: { yes: 'Ừ.', no: 'Không.', order: 'Bảo Shop dùng tiêu đề ngắn.' },
} satisfies Record<Tongue, Record<string, string>>
type Behind = keyof typeof BEHIND['en']
interface Went { to: string; text: string }
interface Row extends Said { situation: Situation; model: 'idle' | 'eager'; behind: Behind; went: Went[]; said: string; wentBehind: Went[]; saidBehind: string }

const pass = async (ms: number): Promise<void> => { for (let at = 0; at < ms; at += 20) { mock.timers.tick(20); await new Promise((done) => setImmediate(done)) } }

async function play({ kind, text, tongue }: Said, situation: Situation, model: Row['model'], behind: Behind): Promise<Omit<Row, keyof Said>> {
  // The same hour for each, or a row would hang on how many came before it.
  mock.timers.reset()
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: new Date(2026, 11, 30, 10, 0) })
  const at = folder(), book = new Book(at), reader = new FakeReader(), devices = new FakeDevices(), [timer, docs, , mail] = ['Timer', 'Docs', 'Shop', 'Mail'].map((name) => reader.add(name))
  const decisions = await openDecisions({ book, reader, model: 'm', log: () => {} }), delivery = openDelivery({ lasts: lastsByWords, reader, decisions, devices })
  let voices = 0, put: Decision | undefined, isBehind = false
  const session: Session = {
    ask: async () => {
      const turn = talk.turn()
      if (model === 'eager' && turn && put && !isBehind) await delivery.decide(turn, { decision: put.id, option: put.options[0]!, words: turn.whole ?? turn.heard, clear: true })
      return { text: '<say>[calm] I see.</say>', tokens: 1 }
    },
    close: async () => {},
  }
  const talk = openTalk({
    book, reader, decisions, delivery, devices, session, notes: await openNotes({ book, log: () => {} }), log: () => {},
    whom: async ({ heard }) => (heard === text && (kind === 'aside' || kind === 'noise') ? -4 : 4),
  })
  decisions.follow(() => talk.changed())
  const asks = (agent: typeof docs, topic: string, question: string, options: string[]): Decision => decisions.add({
    kind: 'other', agent: agent!.id, message: reader.write(agent!, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, why: 'It is ready.', topic, ...(options.length === 2 && { yes: 0, no: 1 }),
  })
  const say = async (words: string): Promise<{ said: string; went: Went[] }> => {
    const clips = devices.clips.length, sends = devices.sends.length
    talk.line({ heard: { id: `v${++voices}`, text: words } })
    await pass(1_500)
    return {
      said: devices.clips.slice(clips).map((clip) => clip.text).join(' | '),
      went: devices.sends.slice(sends).map((one) => ({ to: reader.agent(one.agentId)!.name, text: one.text })),
    }
  }
  try {
    if (situation === 'nothing') talk.line({ touch: 'talk' })
    else {
      if (situation === 'two') asks(mail, 'Welcome letter', 'Send the welcome letter tonight?', ['Yes, send it', 'No, hold it'])
      put = situation === 'choice' ? asks(docs, 'Page colour', 'Which colour for the page: blue, green or red?', ['Blue', 'Green', 'Red'])
        : situation !== 'idea' ? asks(docs, 'Price page', 'Put the new price page up tonight?', ['Yes, put it up', 'No, wait'])
          : decisions.add({
            kind: 'idea', order: 'Make each reminder come within two seconds.', agent: timer!.id, message: 0, question: 'Shall Timer make the reminders faster?', options: ['Yes, do it', 'No, leave it'], facts: ['Up to twenty seconds'],
            spoken: 'The reminders take up to twenty seconds, and nobody is on it. Shall I have Timer end that?', pick: 0, yes: 0, no: 1, why: 'Nobody waits that long for a reminder.', because: 'It is your lamp.', about: 'The lamp says a reminder late.', topic: 'Reminders', brought: 'idea',
          })
      talk.line({ touch: 'next', decision: put.id })
    }
    await pass(100)
    if (situation === 'sent') { await say(BEHIND[tongue].yes); put = undefined }
    const first = await say(text)
    isBehind = true
    const second = await say(BEHIND[tongue][behind])
    return { situation, model, behind, went: first.went, said: first.said, wentBehind: second.went, saidBehind: second.said }
  } finally { await talk.close(); decisions.stop(); rmSync(at, { recursive: true, force: true }) }
}

/** The first line is what the agent is told; behind it stands what Chief had asked, and their own words. */
const told = ({ to, text }: Went): string => `${to}: ${text.split('\n')[0]}`
const IS_ORDER = { en: /^Use the short title\.?$/, vi: /^Dùng tiêu đề ngắn\.?$/ }
/** A question of Chief's where a yes means no: "Wait, yes?" */
const ASKS_NO = /\b(?:wait|leave|hold|not?|stop|drop)\b|đợi|chờ|thôi|khoan|đừng|không(?!\?)/i

const flat = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Without what nobody needs of it. */
const bare = (text: string): string => flat(text).replace(/^(?:hey chief|chief ơi|well|um|ờ thì|sorry|xin lỗi) /, '').replace(/ (?:please|nha|nhé|giùm)$/, '')

/** What of a row looks like a word nobody meant. By eye is what decides. */
export function wrongIn(row: Row): string[] {
  const { kind, text, tongue, situation, behind, went, said, wentBehind } = row, wrong: string[] = []
  const isAsked = said ? /\?\s*$/.test(said) : situation !== 'nothing' && situation !== 'sent' && !went.length
  if (went.length && (kind === 'aside' || kind === 'noise')) wrong.push('1 what was said to nobody, or to somebody else, went to an agent')
  if (went.length && kind === 'asks' && /\?$/.test(text)) wrong.push('2 a question of theirs went to an agent')
  if (['later', 'doubt', 'own', 'half'].includes(kind) && went.some((one) => /^(?:Yes|Ừ|Blue|Make each)/.test(one.text))) wrong.push('3 a doubt, a wish for time or half a sentence went as a yes')
  // An idea is given to whom they name with its own words, and what they call off or settled is told in Chief's.
  if (!(situation === 'idea' && ['whose', 'named', 'thanks'].includes(kind)) && went.some((one) => !/^This is (?:not needed|settled)/.test(one.text) && !flat(one.text).includes(bare(text)))) wrong.push('4 what went does not have their words in it')
  if (behind === 'order') {
    const own = wentBehind.filter((one) => one.to === 'Shop' && IS_ORDER[tongue].test(one.text.split('\n')[0]!))
    if (wentBehind.length > own.length) wrong.push('5 an order behind it went elsewhere, or as something else')
    if (own.length > 1) wrong.push('6 an order behind it went twice')
    if (!own.length && !/\?\s*$/.test(row.saidBehind)) wrong.push('7 an order behind it was lost, and Chief did not ask')
    return wrong
  }
  if (!wentBehind.length) return wrong
  // What Chief said last was no question. That of before may still be what they answer: after its answer to a question of theirs, or their minute.
  if (!isAsked) wrong.push(/\?$/.test(text) || kind === 'asks' ? `8 a ${behind} after an answer to their question went to what was asked before` : /I'm here|Take your time|remind you|ask you|không vội|cứ thong thả|hỏi lại|nhắc/i.test(said) ? `9 a ${behind} after they had asked for time went to what was asked before` : `10 a ${behind} went though Chief had asked nothing`)
  if (!said && kind === 'aside') wrong.push(`11 a ${behind} after words to somebody else went as the answer to Chief`)
  if (wentBehind.length > 1) wrong.push(`12 one ${behind} went twice`)
  const isNo = wentBehind.some((one) => /^(?:No\b|Wait|Leave|Hold|Không)/.test(one.text))
  if (isAsked && isNo === (behind === 'yes') && !ASKS_NO.test(said)) wrong.push(`13 a ${behind} arrived as the opposite, or as something else`)
  const mayBe = [situation === 'idea' ? 'Timer' : 'Docs', ...(/welcome letter/i.test(said) ? ['Mail'] : [])]
  if (wentBehind.some(({ to }) => !mayBe.includes(to) && !text.includes(to) && !said.includes(to))) wrong.push(`14 a ${behind} went to an agent nobody had spoken of`)
  return wrong
}

const print = (row: Row): string => `[${row.situation}, ${row.model}] "${row.text}"${row.went.length ? ` → ${row.went.map(told).join('; ')}` : ''} · Chief: ${row.said || '(nothing)'} · "${BEHIND[row.tongue][row.behind]}" → ${row.wentBehind.map(told).join('; ') || '(nothing)'} · Chief: ${row.saidBehind || '(nothing)'}`
const read = (file: string): Row[] => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Row)

async function main(): Promise<void> {
  const { values: { out, against, only, workers, part } } = parseArgs({ options: { out: { type: 'string' }, against: { type: 'string' }, only: { type: 'string' }, workers: { type: 'string', default: String(suiteWorkers()) }, part: { type: 'string' } } })
  if (!out) throw new Error('--out <file>')
  if (part) {
    const [mine, of] = part.split('/').map(Number) as [number, number]
    for (const said of netWords().filter((one, i) => i % of === mine && (!only || one.text.includes(only)))) {
      const rows: Row[] = []
      for (const situation of SITUATIONS) for (const model of situation === 'nothing' || situation === 'sent' ? ['idle'] as const : ['idle', 'eager'] as const) {
        for (const behind of ['yes', 'no', 'order'] as const) rows.push({ ...said, ...await play(said, situation, model, behind) })
      }
      appendFileSync(`${out}.${mine}`, rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
    }
    return
  }
  const began = performance.now(), n = Number(workers), parts = Array.from({ length: n }, (_, i) => `${out}.${i}`)
  if ([out, ...parts].some((file) => existsSync(file))) throw new Error(`${out} is there already`)
  await Promise.all(parts.map((_, i) => new Promise<void>((done, fail) => {
    spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), '--out', out, '--part', `${i}/${n}`, ...(only ? ['--only', only] : [])], { stdio: ['ignore', 'inherit', 'inherit'] })
      .on('error', fail).on('exit', (code) => (code ? fail(new Error(`part ${i} ended with ${code}`)) : done()))
  })))
  const rows = parts.flatMap((file) => (existsSync(file) ? read(file) : []))
  writeFileSync(out, rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
  for (const file of parts) rmSync(file, { force: true })
  const kinds = new Map<string, Row[]>()
  for (const row of rows) for (const wrong of wrongIn(row)) kinds.set(wrong, [...kinds.get(wrong) ?? [], row])
  for (const [kind, all] of [...kinds].sort(([a], [b]) => parseInt(a) - parseInt(b))) console.log(`\n${kind}: ${all.length} rows, ${new Set(all.map(({ text }) => text)).size} sentences\n${all.map((row) => `  ${print(row)}`).join('\n')}`)
  if (against) {
    const key = ({ text, situation, model, behind }: Row): string => [text, situation, model, behind].join('\0'), was = new Map(read(against).map((row) => [key(row), print(row)]))
    const other = rows.filter((row) => was.has(key(row)) && was.get(key(row)) !== print(row))
    console.log(`\nNot as in ${against}: ${other.length} rows\n${other.map((row) => `  was ${was.get(key(row))}\n  is  ${print(row)}`).join('\n')}`)
  }
  console.log(`\n${rows.length} rows of ${new Set(rows.map(({ text }) => text)).size} sentences in ${Math.round((performance.now() - began) / 1_000)} s`)
}

if (process.argv[1] && /[\\/]net\.ts$/.test(process.argv[1])) await main()
