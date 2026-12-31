// The agents of one computer, from their rows and their kept words (agents.ts), over real files with made-up words.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentRow } from '../shared/words.js'
import type { ChiefChange, ChiefMessage } from '../types.js'
import { Agents } from './agents.js'
import { Kept, type KeptLine } from './kept.js'

let folder: string, kept: Kept, told: ChiefChange[], back: string[], agents: Agents
const at = (minute: number): string => new Date(Date.UTC(2026, 11, 30, 9, minute)).toISOString()
const row = (state: AgentRow['state'], more: Partial<AgentRow> = {}): AgentRow => ({ id: 'agent-a', name: 'shed', engine: 'Claude Code', engineId: 'claude', folder: 'garden', state, at: at(0), conversation: 's-1', ...more })
const made = (): Agents => new Agents({ id: 'computer-1', name: 'Studio' }, { kept, changed: (change) => { told.push(change) }, tookBack: (was) => { back.push(was) } })
/** Written first, as whoever tells of it does. */
const say = (from: ChiefMessage['from'], text: string, minute: number, more: Partial<KeptLine> = {}): ChiefMessage[] => kept.append('computer-1', 'agent-a', [{ at: at(minute), from, text, ...more }]).map(({ n, at: when, from: who, text: words, program }) => ({ n, at: when, from: who, text: words, ...(program && { program }) }))
const hear = (from: ChiefMessage['from'], text: string, minute: number, more: Partial<KeptLine> = {}): void => { agents.words('agent-a', say(from, text, minute, more)) }
const brief = (): unknown[] => told.map(({ agent, messages, ended, older }) => [agent.state, messages.map(({ text }) => text), ended, ...(older ? ['older'] : [])])

beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'listen-agents-')); kept = new Kept(folder); told = []; back = []; agents = made() })
afterEach(() => { rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

it('tells what an agent says as it says it, and that its turn ended after its last words', () => {
  agents.row(row('working'))
  hear('person', 'Paint the shed.', 1)
  hear('agent', 'It is blue now.', 2)
  agents.row(row('idle', { at: at(3) }))
  expect(brief()).toEqual([['working', [], false], ['working', ['Paint the shed.'], false], ['working', ['It is blue now.'], false], ['idle', [], true]])
  expect(agents.get('agent-a')).toEqual({ id: 'agent-a', machine: 'computer-1', machineName: 'Studio', name: 'shed', engine: 'Claude Code', engineId: 'claude', folder: 'garden', state: 'idle', conversation: 's-1', last: 2, answered: 1, person: 1, personAt: at(1), at: at(3) })
  // The same row again, or one with another name alone, is no news.
  agents.row(row('idle', { at: at(3), name: 'barn' }))
  expect(told).toHaveLength(4)
  expect(agents.get('agent-a')!.name).toBe('barn')
})

it('tells of words that come once it rests as of an end, and of what others tell it as of none', () => {
  agents.row(row('idle'))
  hear('other', 'The door is next.', 1)
  hear('agent', 'Late words.', 2)
  expect(brief().slice(1)).toEqual([['idle', ['The door is next.'], false], ['idle', ['Late words.'], true]])
  expect(agents.get('agent-a')).toMatchObject({ last: 2, answered: 1, person: 0, personAt: '' })
})

it('tells of a question, of another in its place, and of its end', () => {
  const question = (id: string): AgentRow['question'] => ({ id, text: 'Which colour?', options: ['Red', 'Blue'] })
  agents.row(row('asking', { question: question('q1') }))
  agents.row(row('asking', { question: question('q2') }))
  agents.row(row('working'))
  expect(told.map(({ agent, ended }) => [agent.state, agent.question?.id, ended])).toEqual([['asking', 'q1', true], ['asking', 'q2', true], ['working', undefined, false]])
  expect('question' in agents.get('agent-a')!).toBe(false)
})

it('has what one said before its row: its newest turn as news, and what was before that behind it', () => {
  hear('person', 'Paint the shed.', 1)
  hear('agent', 'It is blue now.', 2)
  hear('person', 'And the door?', 3)
  hear('other', 'A timer went off.', 4, { program: true })
  hear('agent', 'The door too.', 5)
  expect(told).toEqual([])
  agents.row(row('idle'))
  expect(brief()).toEqual([['idle', ['And the door?', 'A timer went off.', 'The door too.'], true], ['idle', ['Paint the shed.', 'It is blue now.'], false, 'older']])
  expect(agents.get('agent-a')).toMatchObject({ last: 5, answered: 3, person: 3, personAt: at(3) })
})

it('knows of one it meets what is kept of it, which is no news', () => {
  say('person', 'Paint the shed.', 1)
  say('agent', 'It is blue now.', 2)
  agents.row(row('idle'))
  expect(brief()).toEqual([['idle', [], false]])
  expect(agents.get('agent-a')).toMatchObject({ last: 2, answered: 1, person: 1, personAt: at(1) })
})

it('goes on after a restart with what it knew, and with what was kept since', () => {
  agents.row(row('working'))
  hear('person', 'Paint the shed.', 1)
  const before = structuredClone(agents.get('agent-a')!)
  say('agent', 'It is blue now.', 2)
  told = []
  agents = made()
  agents.resume({ ...before, question: { id: 'q1', text: 'Which colour?', options: [] } })
  expect(agents.list()).toEqual([{ ...before, last: 2 }])
  expect(told).toEqual([])
  agents.row(row('idle', { at: at(3) }))
  expect(brief()).toEqual([['idle', [], true]])
  // They wrote to it before all that is kept.
  agents = made()
  agents.resume({ ...before, id: 'agent-b', last: 9, person: 4, answered: 4, personAt: at(1) })
  expect(agents.get('agent-b')).toMatchObject({ last: 9, person: 0, answered: 0, personAt: at(1) })
})

it('has one from before that got no row at rest, once all have theirs', () => {
  agents.row(row('working'))
  const before = structuredClone(agents.get('agent-a')!)
  told = []
  agents = made()
  agents.resume(before)
  agents.resume({ ...before, id: 'agent-b' })
  agents.row(row('working'))
  agents.met()
  agents.met()
  expect(told.map(({ agent, ended }) => [agent.id, agent.state, ended])).toEqual([['agent-b', 'stopped', true]])
})

it('has how many commands one left running', () => {
  agents.row(row('idle', { background: { count: 2 } }))
  expect([agents.runs('agent-a'), agents.runs('nobody')]).toEqual([2, null])
  agents.row(row('idle'))
  expect(agents.runs('agent-a')).toBe(0)
})

it('has the person\'s last word anew where one was not theirs', () => {
  agents.row(row('working'))
  hear('person', 'Paint the shed.', 1)
  hear('person', 'Go on.', 2)
  kept.amend('computer-1', 'agent-a', (line) => (line.n === 2 ? { ...line, from: 'other', program: true } : line))
  agents.words('agent-a', [], [2])
  expect(agents.get('agent-a')).toMatchObject({ last: 2, answered: 1, person: 1, personAt: at(1) })
  kept.amend('computer-1', 'agent-a', (line) => ({ ...line, from: 'other', program: true }))
  agents.words('agent-a', say('agent', 'It is blue now.', 3), [1])
  expect(agents.get('agent-a')).toMatchObject({ last: 3, answered: 0, person: 0, personAt: '' })
  expect(back).toEqual([at(2), at(1)])
})

it('tells once that one is gone, and of nobody that it never met', () => {
  agents.row(row('idle'))
  agents.gone('agent-a')
  agents.gone('agent-a')
  hear('agent', 'Never told.', 1)
  agents.gone('agent-a')
  expect(brief()).toEqual([['idle', [], false], ['gone', [], false]])
  expect(agents.list()).toEqual([])
})

it('has the computer\'s new name', () => {
  agents.row(row('idle'))
  agents.rename('Garden room')
  expect(agents.get('agent-a')!.machineName).toBe('Garden room')
  agents.row(row('working'))
  expect(told.at(-1)!.agent.machineName).toBe('Garden room')
})
