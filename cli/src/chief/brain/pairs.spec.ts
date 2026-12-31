/**
 * Two things in one breath. Each meaning before each, right after "Open the shop tonight?", and for every pair what may go to whom: what decides asks
 * one list after another, and whichever knew a part of the sentence had decided for all of it. "Open it, wait, no", "open it, but never mind" and
 * "open it, but I'm not sure" had gone out as they were, and an order for another agent went to the one that had asked. Made-up words only.
 */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, lastsByWords } from './testing/fakes.js'

/** What they mean, and how they say it. */
const SAID = {
  yes: 'yes', no: 'no', open: 'open it', shut: 'keep it closed', own: 'only for the neighbours', later: 'ask me later', over: "it's not needed any more", other: 'have the shelf agent stop', asker: 'tell Van to wait',
  doubt: "I'm not sure", asks: 'what does it cost?', tells: "it's raining here", thanks: 'thanks', again: 'say that again', back: 'wait, no', never: 'never mind',
}
type Is = keyof typeof SAID
const YES = 'Yes, open it', NO = 'No, keep it closed', OFF = 'This is not needed any more.', SIGN: Partial<Record<Is, number>> = { yes: 1, open: 1, no: -1, shut: -1 }

/** What is wrong with what went out, where they said [first] and then [then]. */
function against(first: Is, then: Is, sent: Array<{ to: 'van' | 'shelf'; what: string }>): string[] {
  const all = [first, then], signs = all.flatMap((one) => SIGN[one] ?? []), wrong: string[] = [], van = sent.find((one) => one.to === 'van')?.what, shelf = sent.find((one) => one.to === 'shelf')?.what
  const says = (is: boolean, what: string): void => { if (is) wrong.push(what) }
  if (shelf !== undefined) {
    says(!all.includes('other'), 'an agent that nobody named was sent something')
    says(first !== 'other' && !/^(?:wait|stop)\b/i.test(shelf), 'it has what was not for it')
    says(['back', 'doubt', 'never'].includes(then), 'they took the order back, or were not sure of it')
    says(/ask me|remind me/i.test(shelf), 'it was told to come back to them, which is for Chief')
  }
  if (van !== undefined) {
    says(/shelf/i.test(van), 'the order for another went to the one that asked')
    says(!all.some((one) => one in SIGN || one === 'own' || one === 'over' || one === 'never' || one === 'asker'), 'nothing in it answers')
    says(van === YES && (!signs.length || signs.at(-1)! < 0), 'a yes that they did not give, or gave up')
    says(van === NO && (!signs.length || (signs.at(-1)! > 0 && then !== 'yes')), 'a no that they did not give, or gave up')
    says(van === OFF && !all.includes('over') && !all.includes('never'), 'nobody said that it is not needed')
    says(then === 'never' && van !== OFF, 'they let go of it')
    says(then === 'back' || then === 'doubt', 'they took it back, or were not sure')
    says(then === 'later' && [YES, NO, OFF].includes(van), 'they want it later')
    says(first === 'asker' && /ask me|remind me/i.test(van), 'it was told to come back to them, which is for Chief')
    says(first === 'doubt' && !(then in SIGN || then === 'own' || then === 'asker'), 'they were not sure')
  }
  return wrong
}

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, van: ChiefAgent
beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  ;[van] = ['Van', 'Shelf'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const session: Session = { ask: async () => ({ text: '<say></say>', tokens: 1 }), close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ lasts: lastsByWords, reader, decisions, devices }), devices, session, log: () => {} })
})
afterEach(async () => { await talk.close(); decisions.stop() })
/** A new talk, and the question is put to them in it. */
const asks = async (): Promise<void> => {
  talk.line({ over: 'silence' })
  for (const one of decisions.open()) decisions.close(one.id, 'moved_on')
  const from = devices.clips.length
  const d = decisions.add({ kind: 'other', agent: van.id, message: reader.write(van, 'agent', 'Open the shop tonight?').n, question: 'Open the shop tonight?', options: [YES, NO], facts: [], spoken: 'Open the shop tonight?', pick: 0, why: 'It is ready.', topic: 'Shop', yes: 0, no: 1 })
  talk.line({ touch: 'next', decision: d.id })
  await devices.until(() => devices.clips.length > from)
}

const joined = (one: string, other: string): string[] => {
  const upper = (words: string): string => words[0]!.toUpperCase() + words.slice(1)
  return [`${upper(one)}${one.endsWith('?') ? '' : '.'} ${upper(other)}`, `${upper(one.replace(/\?$/, ''))}, ${other}`, ...(one.endsWith('?') ? [] : [`${upper(one)}, but ${other}`, `${upper(one)} and ${other}`])]
}
it.each(Object.keys(SAID) as Is[])('two things in one breath, the first of them "%s": nothing goes out that they did not mean', async (first) => {
  const wrong: string[] = [], all = Object.keys(SAID) as Is[]
  for (const [n, then] of all.entries()) {
    if (then === first) continue
    // Each way to join them has its turn.
    const ways = joined(SAID[first], SAID[then]), words = ways[(all.indexOf(first) + n) % ways.length]!
    await asks()
    const from = devices.clips.length, over = devices.ends + devices.missed, had = devices.sends.length
    talk.line({ heard: { id: `v${from}`, text: words } })
    await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > over)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    const sent = devices.sends.slice(had).map(({ agentId, text }) => ({ to: agentId === van.id ? 'van' as const : 'shelf' as const, what: text.split('\n')[0]! }))
    wrong.push(...against(first, then, sent).map((what) => `"${words}" -> ${sent.map((one) => `${one.to}: ${one.what}`).join(' + ')}: ${what}`))
  }
  expect(wrong).toEqual([])
}, 30_000)

/** The same behind "Shall I tell Van: …?": with a full stop after it the yes had been taken by itself, and what they went on to say heard only then. */
it('a yes to what was said back sends it, and not where they end in a no, a doubt, later or a limit', async () => {
  const went: string[] = []
  for (const then of Object.keys(SAID) as Is[]) for (const words of joined('yes', SAID[then])) {
    await asks()
    for (const one of ['how is Shelf', 'put them up tonight']) {
      const before = devices.clips.length
      talk.line({ heard: { id: `b${before}`, text: one } })
      await devices.until(() => devices.clips.length > before)
      while (talk.turn()) await new Promise((done) => setImmediate(done))
    }
    expect(devices.clips.at(-1)!.text).toBe('Shall I tell Van: put them up tonight?')
    const from = devices.clips.length, over = devices.ends + devices.missed, had = devices.sends.length
    talk.line({ heard: { id: `v${from}`, text: words } })
    await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > over)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    if (devices.sends.slice(had).some((one) => /put them up/.test(one.text.split('\n')[0]!)) && !['yes', 'asks', 'tells', 'thanks', 'other', 'asker', 'open'].includes(then)) went.push(words)
  }
  expect(went).toEqual([])
}, 30_000)
