/**
 * Part 6, "answers are never older than what Listen has": a made-up morning run through Think and Talk as they are, on a clock of
 * their own. Agents fail, mend and fail during a talk; at set moments after each the person asks what code answers ("is anything
 * broken?", "how is X?", "how is everything?"), and each answer is held against how the agents stand in Listen at that moment.
 * Think's model is a stand-in that writes the page from what Think shows it, so the page is as late as Think makes it. Talk's model is a
 * stand-in that reads well: it names the agents its brief tells it failed. No model, no network.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Book } from '../../shared/book.js'
import type { ChiefMessage } from '../../types.js'
import { openDecisions, type Decisions } from '../decisions.js'
import { openDelivery } from '../deliver.js'
import type { Answer } from '../look.js'
import { openNotes, type Notes } from '../notes.js'
import { stamp } from '../page.js'
import { hasFailed } from '../passing.js'
import { holdLooks } from '../reason.js'
import type { Session } from '../session.js'
import { openTalk, type Talk } from '../talk.js'
import { openThink } from '../think.js'
import { clock, type Clock, type Kept } from './kept.js'
import { FakeDevices, folder, lastsByWords } from './fakes.js'

const START = new Date(2026, 11, 30, 9, 0).getTime()
const MINUTE = 60_000
const STEP_MS = 5_000
/** How long a round of Think's takes: a modest guess, as up to 4,000 tokens at 25 a second may be thought in one. */
const ROUND_MS = 30_000
/** How Talk's stand-in begins: the model was asked, where code did not answer. */
const MODEL = 'As I read it,'

type Said = [minute: number, from: ChiefMessage['from'], text: string]
const FINE: Said[] = [[-60, 'person', 'Keep it going.'], [-55, 'agent', 'It runs well, nothing to do today.']]
/** By name: what each writes, in minutes from the start, and how it stands at the end. */
const MORNING: Record<string, { said: Said[]; state: 'idle' | 'failed' }> = {
  Docs: { state: 'idle', said: [[-60, 'person', 'Build the docs.'], [-30, 'agent', 'The build of the docs stops on the new font.'], [-30, 'harness', 'Stopped on an error.'], [19, 'person', 'Try again with the old font.'], [20, 'agent', 'Mended: the docs build again with the old font, every page is there.']] },
  Shop: { state: 'failed', said: [[-60, 'person', 'Take the payments live.'], [-50, 'agent', 'The payments are live, every test passes.'], [39, 'person', 'Add the refunds.'], [40, 'agent', 'The payment step crashed while I added the refunds.'], [40, 'harness', 'Stopped on an error.']] },
  Prices: { state: 'failed', said: [[-60, 'person', 'Put the new prices on.'], [-45, 'agent', 'The new prices are on the site.'], [60, 'person', 'Add the yearly plan.'], [61, 'agent', 'The yearly plan crashed the price page.'], [61, 'harness', 'Stopped on an error.']] },
  Mail: { state: 'idle', said: FINE },
  Pumps: { state: 'idle', said: FINE },
}
/** The talk that holds Think, in minutes. */
const TALK: [from: number, to: number] = [60, 66]
/** When the person asks, in minutes, and what. Each event is asked of 5 s, a minute and five minutes after it. */
const ASKED: Array<[minute: number, heard: string]> = [0, 20, 40, 61].flatMap((at) => [at + 5 / 60, at + 1, at + 5].flatMap((when) => [
  [when, 'is anything broken?'], [when + 0.2, `how is ${at === 20 ? 'docs' : at === 40 ? 'the shop' : at === 61 ? 'prices' : 'docs'}?`], [when + 0.4, 'how is everything going?'],
] as Array<[number, string]>))

const no: Answer = { asks: '', if_silent: '', need: 'choice', forbidden_by: '', bring: false, why: 'a report', question: '', options: [], pick: 0, pick_why: '', kind: 'other', spoken: '', facts: [] }

let at: Clock, notes: Notes, decisions: Decisions, devices: FakeDevices, talk: Talk, think: ReturnType<typeof openThink>, dir: string

beforeEach(async () => {
  toldFailing.clear()
  vi.useFakeTimers({ now: START - 61 * MINUTE })
  dir = folder()
  const messages = new Map<string, ChiefMessage[]>()
  const kept: Kept = {
    machines: [], messages,
    agents: Object.entries(MORNING).map(([name, { said, state }]) => {
      messages.set(name, said.map(([minute, from, text], i) => ({ n: i + 1, at: new Date(START + minute * MINUTE).toISOString(), from, text })))
      return { id: name, machine: 'm', machineName: 'the Mac', name, engine: 'Codex', folder: `/work/${name.toLowerCase()}`, state, last: 0, answered: 0, person: 0, personAt: '', at: '' }
    }),
  }
  at = clock(kept, Date.now())
  const book = new Book(dir)
  notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book: new Book(dir), reader: at.reader, model: 'm', log: () => {} })
  // Think's model, a stand-in: of each agent it is shown, a line of how it stands as its newest words say.
  const lines = new Map<string, string>()
  const thinks: Session = {
    ask: async (text, { signal } = {}) => {
      await new Promise<void>((done, stopped) => { const wait = setTimeout(done, ROUND_MS); signal?.addEventListener('abort', () => { clearTimeout(wait); stopped(new Error('cancelled')) }) })
      const tools: Array<{ name: string; in: string; out: string; ms: number }> = []
      for (const [, name] of text.matchAll(/^=== (?:agent (?=\w))?(\w+)/gm)) {
        const agent = at.reader.agent(name!), [last] = agent ? await at.reader.read(agent.id, { limit: 1, by: 'agent' }) : []
        if (!agent || !last) continue
        lines.set(agent.name, `${agent.state === 'failed' ? 'Failed: ' : ''}${last.text} (${stamp(last.at)})`)
        tools.push({ name: 'write_page', in: JSON.stringify({ project: agent.name, lines: [lines.get(agent.name)] }), out: 'Written.', ms: 1 })
      }
      // Written as its tool writes it, and said so as a session says what its tools did.
      notes.writePage([...lines].map(([name, line]) => `## ${name}\n- ${line}\n`).join('\n'))
      return { text: 'ok', tokens: 1, run: { out: 'ok', ms: ROUND_MS, tokens: 1, tools } }
    },
    close: async () => {},
  }
  think = openThink({
    folder: dir, reader: at.reader, decisions, notes, session: thinks, log: () => {}, now: () => Date.now(), timed: true,
    ask: {
      by: 'stand-in',
      look: async (_, options) => { const only = options.only ?? [1, 2, 3]; only.forEach((n) => options.onAnswer?.(no, n)); return { answers: only.map(() => no), failed: [], runs: [] } },
      check: async () => ({ text: '{"same": "", "settled": null, "why": "nothing"}', ms: 1 }), still: async () => ({ text: '{"is": "open"}', ms: 1 }),
      say: async () => ({ text: '', ms: 1 }), about: async () => ({ text: '', ms: 1 }), comes: async () => ({ text: '', ms: 1 }), unlike: async () => ({ text: '{"new": "something"}', ms: 1 }),
      passing: async () => ({ text: '', ms: 1 }), borne: async () => 6, nears: async () => ({ text: '', ms: 1 }), ends: async () => ({ text: '', ms: 1 }), idea: async () => ({ text: '', ms: 1 }),
    },
  } as Parameters<typeof openThink>[0])
  devices = new FakeDevices()
  // Talk's model, a stand-in that reads well: of the agent they ask about, or of all, those that failed by the page, unless what came after
  // it says otherwise, and those that failed by what came after it. Like a session it keeps its conversation: each turn brings only what
  // changed of the page.
  const pageSaid = new Map<string, boolean>()
  const says: Session = {
    ask: async (text) => {
      for (const m of text.matchAll(/^## (\w+)\n(?:As you say it:.*\n)?- (Failed:)?/gm)) pageSaid.set(m[1]!, m[2] !== undefined)
      const heard = [...text.matchAll(/They said: "([^"]*)"/g)].at(-1)?.[1]?.toLowerCase() ?? '', of = Object.keys(MORNING).find((name) => heard.includes(name.toLowerCase()))
      const since = new Map([...(/<since>([\s\S]*?)<\/since>/.exec(text)?.[1] ?? '').matchAll(/^(\w+): (\w+) since/gm)].map((m) => [m[1]!, m[2]!]))
      const onPage = [...pageSaid].filter(([name, failed]) => failed && !since.has(name)).map(([name]) => name)
      const failed = [...onPage, ...[...since].filter(([, state]) => state === 'failed').map(([name]) => name)].filter((name) => !of || name === of)
      const said = `${MODEL} ${failed.length ? failed.map((name) => `${name} failed.`).join(' ') : of ? `${of} is fine.` : 'nothing is broken.'}`
      return { text: `<say>[calm] ${said}</say>`, tokens: 1, run: { out: `<say>[calm] ${said}</say>`, ms: 1 } }
    },
    close: async () => {},
  }
  talk = openTalk({ book, reader: at.reader, decisions, notes, delivery: openDelivery({ lasts: lastsByWords, reader: at.reader, decisions, devices }), devices, session: says, log: () => {}, behind: () => think.behind() } as Parameters<typeof openTalk>[0])
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); await think.close(); decisions.stop(); vi.useRealTimers() })

interface Judged { minute: number; heard: string; said: string; wrong: string[] }

/** When each agent was last said to fail. */
const toldFailing = new Map<string, number>()

/** Whether [said] holds against how the agents stand now: every one that failed named, no other named as failing. To "how is
 *  everything" what is new since they last talked may be all that is said: one that failed may be left out once it was told. */
function judge(heard: string, said: string): string[] {
  const all = at.reader.agents(), failed = all.filter((one) => one.state === 'failed').map((one) => one.name)
  const sentences = said.split(/(?<=[.!?])\s+/)
  const asFailing = (name: string): boolean => sentences.some((one) => one.toLowerCase().includes(name.toLowerCase()) && hasFailed(one))
  const of = all.find((one) => heard.includes(one.name.toLowerCase()))
  const asked = of ? [of.name] : heard.includes('broken') || heard.includes('everything') ? all.map((one) => one.name) : []
  return asked.flatMap((name) => {
    const isFailed = failed.includes(name), told = of ? hasFailed(said) : asFailing(name)
    // To "how is everything" the projects that are told are a few: one that failed must be among them, one that did not must not fail there.
    if (told) toldFailing.set(name, Date.now())
    if (!of && heard.includes('everything') && !said.toLowerCase().includes(name.toLowerCase()) && (!isFailed || (toldFailing.get(name) ?? 0) > Date.parse(all.find((one) => one.name === name)!.at))) return []
    return isFailed === told ? [] : [`${name} ${isFailed ? 'failed, and was not said to' : 'was said to fail, and stands'}`]
  })
}

it('answers by code no older than what Listen has', async () => {
  const judged: Judged[] = []
  let voice = 0, release: (() => void) | undefined
  const asks = [...ASKED]
  for (let t = START - 60 * MINUTE; t <= START + 70 * MINUTE; t += STEP_MS) {
    await vi.advanceTimersByTimeAsync(t - Date.now())
    at.go(Date.now())
    const minute = (t - START) / MINUTE
    // Think has read the morning before the first question: the page is there to answer from.
    if (minute === 0) expect(notes.page()).toContain('## Docs')
    if (!release && minute >= TALK[0] && minute < TALK[1]) release = holdLooks()
    if (release && minute >= TALK[1]) { release(); release = undefined }
    while (asks.length && asks[0]![0] <= minute) {
      const [, heard] = asks.shift()!, from = devices.clips.length
      talk.line({ heard: { id: `v${++voice}`, text: heard } })
      await vi.advanceTimersByTimeAsync(3_000)
      const said = devices.clips.slice(from).map((clip) => clip.text).join(' ')
      judged.push({ minute, heard, said, wrong: judge(heard, said) })
    }
  }
  release?.()
  const asked = judged.filter((one) => one.said.includes(MODEL)).length
  const table = judged.map((one) => `${one.wrong.length ? 'WRONG' : 'right'} ${one.minute.toFixed(2).padStart(6)} min  ${one.heard.padEnd(26)} ${one.said || '(nothing)'}${one.wrong.length ? `  <- ${one.wrong.join('; ')}` : ''}`)
  // Every answer that is older than Listen, each with what it should have said; and how often the model was asked where code was not.
  expect({ wrong: table.filter((line) => line.startsWith('WRONG')), of: judged.length, modelAsked: asked }).toEqual({ wrong: [], of: 36, modelAsked: expect.any(Number) })
})
