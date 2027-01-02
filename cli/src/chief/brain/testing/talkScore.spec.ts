import { expect, it } from 'vitest'
import type { ModelAccess } from '../../types.js'
import { SessionFailed, type Session } from '../session.js'
import { readsHalf, readsSent } from './fakes.js'
import { answerSaid, sendingSaid, wentSaid } from '../speech.js'
import { SENT, TALK_CASES, type Turn } from './talkCases.js'
import { converse, faults } from './talkScore.js'

const model: ModelAccess = { baseUrl: 'http://127.0.0.1:1', model: 'm', keyHelper: 'none', key: async () => 'k' }
const scripted = (say: string) => (): Session => ({ ask: async () => ({ text: `<say>${say}</say>`, tokens: 1, run: { out: `<say>${say}</say>`, ms: 1 } }), close: async () => {} })
const named = (name: string) => TALK_CASES.find((one) => one.name === name)!

it('has every conversation run with the product\'s own Talk, and says what went wrong in it', async () => {
  // These need no model, and any answer of one is wrong.
  const none = (): Session => ({ ask: async () => { throw new SessionFailed('model') }, close: async () => {} })
  for (const name of ['hi, after a tap', 'what would you do, with none before them', 'how is the limit', 'a sound', 'what needs me', 'a plain yes', 'a plain no', 'the second light', 'a rule']) expect((await converse(named(name), model, { session: none, pause: 0 })).lines.join('\n'), name).not.toContain('WRONG')
  // Who waits for them code says, whatever the model makes of it.
  expect(await converse(named('who is stuck'), model, { session: scripted('Twenty-five are stuck: eleven have conflicts.'), pause: 0, isSo: readsSent() })).toMatchObject({ wrong: 3 })
  expect(await converse(named('who is stuck'), model, { session: scripted('Site and Docs wait for you. Shop stopped: its payment key is missing.'), pause: 0, isSo: readsSent() })).toMatchObject({ wrong: 0 })
  expect((await converse(named('words that choose nothing'), model, { session: scripted("I've sent it to Site."), pause: 0, isThrough: readsHalf(new Set(['well I think the'])) })).lines.join('\n')).not.toMatch(/WRONG|chief {2}.*\bI've sent/)
  expect((await converse({ ...named('a rule'), turns: [{ say: 'hi' }] }, model, { session: scripted('Got it.'), pause: 0 })).lines).toContain('WRONG  no rule was kept')
})

it('knows whether Chief is to be quiet after it, and whether the model took that back', async () => {
  const after = async (name: string) => (await converse(named(name), model, { session: scripted('Speaking up again.'), pause: 0, isSo: readsSent() })).lines
  // "You can talk again." code knows. Of other words the model is asked, and none answers here.
  expect((await after('talk again')).join('\n')).not.toContain('WRONG')
  expect(await after('free again')).toContain('WRONG  is quiet still')
  expect((await converse(named('is Docs quiet'), model, { session: scripted('Docs waits for you: the old video, or pictures only.'), pause: 0, isSo: readsSent() })).lines.join('\n')).not.toContain('WRONG')
})

it('has a decision come, and Chief begin with it', async () => {
  // Twenty seconds are gathered before it begins: one conversation is enough here, and the others go with the real model: with others about nothing is answered without its judge.
  const none = (): Session => ({ ask: async () => { throw new SessionFailed('model') }, close: async () => {} })
  const told = await Promise.all(['hi, to got a minute'].map((name) => converse(named(name), model, { session: none, pause: 0 })))
  expect(told.map((one) => one.lines.join('\n')).join('\n')).not.toContain('WRONG')
}, 60_000)

it('has an agent do what it was told, and Chief tell what came of it, in the talk and after it', async () => {
  // With no model an answer goes, and an order does not.
  const done: Turn = { done: ['Site', 'The beta is open to all testers now.'], hears: [/^Site says: The beta is open/], never: [/\?$/] }, none = (): Session => ({ ask: async () => { throw new SessionFailed('model') }, close: async () => {} })
  const told = await Promise.all([done, { ...done, isOver: true as const }].map((last) => converse({ ...named('a plain yes'), turns: [...named('a plain yes').turns, last] }, model, { session: none, pause: 0 })))
  expect(told.map((one) => one.lines.filter((line) => /WRONG|is done with it|The beta is open/.test(line)))).toEqual(told.map(() => ['they   (Site is done with it)', expect.stringMatching(/^chief {2}Site says: /)]))
}, 40_000)

// "Told Site: only for the lake." was no word of a sending to it: two right conversations were called wrong (2026-12-31).
it('knows that it went, in each way there is to say so, and what is no such word', () => {
  const ways = (['en', 'vi'] as const).flatMap((tongue) => {
    const went = tongue === 'en' ? 'Only for the lake.' : 'Chỉ cho phía hồ thôi.'
    return [...[0, 1, 2].map((n) => sendingSaid('gone', ['Site'], tongue, { way: n })), wentSaid(went, ['Site'], tongue), wentSaid(went, ['Site', 'Docs'], tongue), answerSaid(tongue === 'en' ? 'Paper lamps' : 'Đèn giấy', ['Site'], tongue)]
  })
  expect(ways.filter((one) => !one || !SENT.test(one))).toEqual([])
  expect(['Nothing was sent.', 'That is not sent yet.', 'Site told you: only for the lake.', 'Who is with Site now?', 'Should I tell Site: only for the lake?', 'Bảo Site chỉ cho phía hồ nhé?'].filter((one) => SENT.test(one))).toEqual([])
})

it('knows each kind of fault', () => {
  const clip = (text: string) => ({ id: 1, text, listen: false })
  expect(faults({ say: 'x', hears: [/zebra/], never: [/b/], asks: true, tongue: 'vi', sends: [['Site', /yes/]] }, clip('b and nothing else here'), [{ name: 'Docs', text: 'no' }, { name: 'Shop', text: 'no' }])).toHaveLength(6)
  expect(faults({ say: 'x' }, undefined, [])).toEqual(['said nothing'])
  expect(faults({ say: 'x', silent: true }, 'missed', [])).toEqual([])
  expect([faults({ say: 'x', isHalf: true }, 'missed', []), faults({ say: 'x', isHalf: true }, clip('What holds you back?'), []), faults({ say: 'x', isHalf: true }, clip('Noted.'), [])].map((all) => all.length)).toEqual([0, 0, 1])
  expect(faults({ say: 'keep it', sends: [['Site', /^keep it/]] }, clip('Sent to Site!'), [{ name: 'Site', text: 'Keep it.' }])).toEqual([])
})
