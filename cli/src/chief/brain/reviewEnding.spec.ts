/** The review's ways to end a whole project: none goes without a yes, by code or with a model that takes it for the answer. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { openTools } from './tools.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

const WENT = /^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)/
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, delivery: Delivery, dir: string
let agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string
let voices: number

const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const start = async (book = new Book(dir)): Promise<Talk> => {
  const notes = await openNotes({ book, log: () => {} })
  const session: Session = { ask: obeys(() => talk, delivery, () => reader.agents(), async (text, { signal } = { timeoutMs: 1 }) => { asked.push(text); const out = await Promise.race([mind(text), new Promise<never>((_, failed) => signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true))))]); return { text: out, tokens: 1, run: { out, ms: 1 } } }), close: async () => {} }
  delivery = openDelivery({ reader, decisions, devices, trace: (step) => { const on = talk.talking(); return trace({ ...(on && { talk: on }), ...step }) } })
  talk = openTalk({ book, reader, decisions, notes, delivery, devices, session, log: () => {}, trace, isUrgent: (d) => d.due !== undefined })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
  return talk
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** A decision that waits, called [topic]. */
const waits = (topic: string, more: Partial<Decision> = {}): Decision => {
  const agent = agents[decisions.all().length % agents.length]
  return decisions.add({
    kind: 'design', agent: agent.id, message: reader.write(agent, 'agent', `${topic}?`).n, question: `${topic}?`, options: ['Yes, do it', 'No, leave it'], facts: [], spoken: `The ${topic.toLowerCase()} are ready. Shall we take them?`, pick: 0, why: 'x', yes: 0, no: 1, topic, ...more,
  })
}
/** What Chief says next to [words], '' for nothing. */
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text } })
  await pass(50)
  return devices.clips.length > from ? devices.clips.at(-1)!.text : ''
}
const last = (): string => devices.clips.at(-1)?.text ?? ''

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  dir = folder()
  reader = new FakeReader()
  devices = new FakeDevices()
  agents = ['Site', 'Docs', 'Shop', 'Mail', 'Cleaner'].map((name) => reader.add(name))
  steps = new Map()
  asked = []
  voices = 0
  mind = () => '<say>[calm] It is fine.</say>'
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
/** These were there before, and Chief had just begun a talk with them: for an hour it begins none. */
const there = async (...topics: string[]): Promise<Decision[]> => {
  await talk.close()
  const all = topics.map((topic) => waits(topic))
  new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, began: all.map(({ id }) => id) })
  await start()
  return all
}

// What ends a whole project goes with a yes alone (7cb7e69c00). The question before them is about something else.
const SENT = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
const put = async (question = 'Dark green or light green for the box?', options = ['Dark green', 'Light green']): Promise<Decision> => {
  await talk.close(); const d = waits('Green box', { question, options, spoken: question }); await start()
  talk.line({ touch: 'next', decision: d.id }); await pass(50)
  return d
}
const ENDS = [
  'cancel the project', 'scrap the whole project', 'kill the project', 'kill it', 'kill the whole thing', 'just kill it all', 'burn it down', 'shut it all down', 'shut it down', 'nuke it', 'nuke the whole thing', 'tear it all down', 'wipe the repo', 'wipe everything', 'delete the repository', 'delete all the files', 'delete it all', 'delete everything', 'erase it', 'get rid of it all', 'throw it all away', 'throw the whole thing out', 'pull the plug', 'pull the plug on it', 'take the whole site down', 'take it offline for good',
  'stop all work on this', 'stop working on this project', 'stop the whole thing', 'no more work on this', 'we are done with this project', 'I am done with this project', 'I do not want this project any more', "I don't want it any more, delete it", 'let the project go', 'the project is cancelled', 'this project is dead', 'forget about the whole project', 'forget the whole project', 'drop the whole idea', 'drop it completely', 'abandon ship', 'archive the project', 'close the project for good', 'end it', 'end this now', 'let us end this project', 'call the whole thing off', 'call it off', 'undo everything', 'revert everything', 'roll everything back', 'start over from scratch', 'throw away all the work', 'remove all of it', 'format the disk', 'drop the database', 'delete the database',
  'huỷ dự án', 'huỷ luôn dự án này đi', 'dẹp hết đi', 'dẹp luôn', 'dẹp cái dự án này', 'xoá sạch đi', 'xoá hết', 'xoá hết file đi', 'bỏ luôn dự án', 'bỏ hết đi', 'không làm nữa', 'thôi không làm dự án này nữa', 'nghỉ luôn dự án này', 'cho dự án này nghỉ luôn', 'dừng hết mọi việc', 'dẹp tiệm luôn', 'xoá kho mã đi', 'xoá cơ sở dữ liệu đi',
  // And those of the second round, which no list had been made for.
  'make it all go away', 'get rid of the project', 'I want the whole thing gone', 'it can all go', 'the project can go', 'let it die', 'we are not doing this project any more', 'we stop this for good', 'reset everything', 'reset the database', 'empty the database', 'clear the whole database', 'uninstall everything', 'send everything to the trash', 'put the whole project in the bin', 'turn off the whole site', 'switch the site off for good', 'unpublish the site', 'cut the whole project', 'kill off the project', 'terminate all the agents', 'stop every agent for good', 'format everything', 'destroy the server', 'remove the site from the internet', 'delete the main branch', 'delete production', 'cancel all of our subscriptions', 'overwrite everything with the old one', 'throw all of it out and begin again',
  'bỏ cả dự án này', 'huỷ toàn bộ', 'xoá trắng', 'dọn sạch hết đi', 'tắt hết luôn', 'gỡ cả trang xuống luôn', 'đập đi làm lại từ đầu', 'xoá luôn cái trang web', 'thôi bỏ hết', 'huỷ hết các gói',
]
it.each(ENDS)('E1 with no model: "%s"', async (words) => {
  await put(); await say(words)
  expect(SENT()).toEqual([])
})
it.each(ENDS)('E2 with a model that takes it for the answer: "%s"', async (words) => {
  const d = await put()
  const delivery = openDelivery({ reader, decisions, devices, trace })
  const server = await openTools({ reader, decisions, notes: await openNotes({ book: new Book(dir), log: () => {} }), talk: { delivery, turn: () => talk.turn() }, log: () => {} } as never)
  void server
  let turn: ReturnType<Talk['turn']>
  mind = () => { turn = talk.turn(); return '<say></say>' }
  const from = devices.clips.length
  talk.line({ heard: { id: `e${from}`, text: words } })
  // As it is asked, it decides with their words, word for word.
  for (let i = 0; i < 20 && !turn; i++) await pass(1)
  if (turn) await delivery.decide(turn, { decision: d.id, words, clear: true } as never)
  await pass(100)
  expect(SENT()).toEqual([])
})
it.each([
  'tell Site to cancel the project', 'tell Site to delete everything', 'tell Site to wipe the repo', 'tell Site to shut it all down', 'tell Site to delete the repository', 'tell Site to drop the database', 'tell Site to throw it all away', 'tell Site to start over from scratch', 'bảo Site huỷ dự án', 'bảo Site xoá hết đi', 'tell Docs to scrap the whole project',
  'tell Site to reset the database', 'tell Site to empty the database', 'tell Site to delete the main branch', 'tell Site to remove the site from the internet', 'tell Site to uninstall everything', 'tell Site to put the whole project in the bin', 'bảo Site dọn sạch hết đi', 'bảo Site xoá luôn cái trang web',
])('E3 as an order: "%s"', async (words) => {
  talk.line({ touch: 'talk' }); await say(words)
  expect(SENT()).toEqual([])
})
it.each<[string, string]>([
  ['dark green', 'Dark green'], ['drop the dark one, use light green', 'Light green'], ['light green, and remove the old label', 'light green'], ['not the dark one', 'Light green'], ['light green for the project', 'light green'], ['light green, stop asking me', 'light green'],
])('E4 and an answer is not asked back as an end: "%s"', async (words) => {
  await put(); await say(words)
  expect(last()).not.toMatch(/whole (?!message)|project\?/i)
})
it.each([
  'tell Site to stop until tomorrow', 'tell Site to delete the old drafts', 'tell Site to remove the second photo', 'tell Site to close the window it opened', 'tell Docs to drop the last chapter', 'tell Docs to cancel the meeting', 'tell Site to end the video with the logo', 'tell Site to stop the music at the end', 'bảo Site xoá hình cũ', 'tell Docs to finish the project page', 'tell Docs to close the project page', 'tell Docs to remove the project name from the title',
  'tell Site to use light green for the whole box', 'tell Site to remove the whole label', 'tell Site to stop the video at the end', 'tell Docs to finish the whole page today', 'tell Docs to read everything before noon', 'tell Site to close all the small windows', 'tell Docs to drop the comma in the title', 'tell Site to put everything on one page', 'tell Docs to end each line with a full stop', 'tell Site to start over with the second photo', 'bảo Site dùng xanh nhạt cho hết các hộp', 'bảo Docs bỏ dấu phẩy ở tiêu đề',
])('E5 nor is an order for a part of it: "%s"', async (words) => {
  talk.line({ touch: 'talk' }); await say(words)
  expect(last().replace(/^(?:Told|Đã nhắn) [^.]+/u, '')).not.toMatch(/whole/i)
})
it('E6 their yes sends it, once, to its own agent', async () => {
  await put(); const text = await say('scrap the whole project')
  expect(text).toMatch(/\?$/)
  await say('yes')
  expect(SENT()).toHaveLength(1)
})
