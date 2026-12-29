import { expect, it } from 'vitest'
import type { ModelAccess } from '../types.js'
import { SessionFailed, type Session } from './session.js'
import { TALK_CASES } from './talkCases.js'
import { converse, faults } from './talkScore.js'

const model: ModelAccess = { baseUrl: 'http://127.0.0.1:1', model: 'm', keyHelper: 'none', key: async () => 'k' }
const scripted = (say: string) => (): Session => ({ ask: async () => ({ text: `<say>${say}</say>`, tokens: 1, run: { out: `<say>${say}</say>`, ms: 1 } }), close: async () => {} })
const named = (name: string) => TALK_CASES.find((one) => one.name === name)!

it('has every conversation run with the product\'s own Talk, and says what went wrong in it', async () => {
  // These need no model, and any answer of one is wrong.
  const none = (): Session => ({ ask: async () => { throw new SessionFailed('model') }, close: async () => {} })
  for (const name of ['hi, after a tap', 'what would you do, with none before them', 'how is the limit', 'a sound', 'what needs me', 'a plain yes', 'a plain no', 'the second light']) expect((await converse(named(name), model, { session: none })).lines.join('\n'), name).not.toContain('WRONG')
  expect(await converse(named('who is stuck'), model, { session: scripted('Twenty-five are stuck: eleven have conflicts.') })).toMatchObject({ wrong: 4 })
  expect(await converse(named('who is stuck'), model, { session: scripted('Site and Docs wait for you. Shop stopped: its payment key is missing.') })).toMatchObject({ wrong: 0 })
  expect((await converse(named('words that choose nothing'), model, { session: scripted("I've sent it to Site.") })).lines.join('\n')).not.toMatch(/WRONG|chief {2}.*\bI've sent/)
  expect((await converse(named('a rule'), model, { session: scripted('Got it.') })).lines).toContain('WRONG  no rule was kept')
})

it('has a decision come, and Chief begin with it', async () => {
  // Twenty seconds are gathered before it begins: one conversation is enough here, and the others go with the real model.
  const none = (): Session => ({ ask: async () => { throw new SessionFailed('model') }, close: async () => {} })
  const told = await Promise.all(['hi, to got a minute', 'the office, to got a minute', 'an order, to got a minute'].map((name) => converse(named(name), model, { session: none })))
  expect(told.map((one) => one.lines.join('\n')).join('\n')).not.toContain('WRONG')
}, 60_000)

it('knows each kind of fault', () => {
  const clip = (text: string) => ({ id: 1, text, listen: false })
  expect(faults({ say: 'x', hears: [/zebra/], never: [/b/], asks: true, tongue: 'vi', sends: [['Site', /yes/]] }, clip('b and nothing else here'), [{ name: 'Docs', text: 'no' }, { name: 'Shop', text: 'no' }])).toHaveLength(6)
  expect(faults({ say: 'x' }, undefined, [])).toEqual(['said nothing'])
  expect(faults({ say: 'x', adds: [/thursday/i] }, clip('b'), [], clip('It comes on Thursday.'))).toEqual([])
  expect(faults({ say: 'x', adds: [/thursday/i] }, clip('b'), [])).toHaveLength(1)
  expect(faults({ say: 'x', adds: [/thursday/i] }, clip('It comes on Thursday.'), [])).toEqual([])
  expect(faults({ say: 'x', adds: 'nothing' }, clip('b'), [], clip('It is live.'))).toHaveLength(1)
  expect(faults({ say: 'x', silent: true }, 'missed', [])).toEqual([])
})
