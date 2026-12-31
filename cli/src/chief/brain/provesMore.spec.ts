/** Whom their words name gets it, and nobody else. Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

interface Step { tap?: string; heard: string; say?: string; offer?: [to: string, words: string]; tell?: [to: string, message: string] }
type Row = [name: string, steps: Step[], goes: string[]]
const O: Step = { heard: 'What is Otter at?', say: 'Otter has the menu ready.', offer: ['Otter', 'Print the menu.'] }
const OV: Step = { heard: 'Otter đang làm gì?', say: 'Otter làm xong thực đơn rồi.', offer: ['Otter', 'In thực đơn ra.'] }
const Q: Step = { heard: 'How is Ribbon doing?', say: 'Ribbon is on the second page.' }, QV: Step = { heard: 'Ribbon sao rồi?', say: 'Ribbon đang làm trang hai.' }
const Y: Step = { heard: 'Yes.', say: 'All right.' }, YV: Step = { heard: 'Ừ.', say: 'Được.' }
// An agent's own question, brought by a touch.
const L: Step = { tap: 'Lamp', heard: '' }, R: Step = { tap: 'Ribbon', heard: '' }, LV: Step = { tap: 'LampVi', heard: '' }
const T = (heard: string, to: string, message: string): Step => ({ heard, say: /[^\x00-\x7f]/.test(heard) ? 'Được.' : 'All right.', tell: [to, message] })
const ROWS: Row[] = [
  ['not to that one, offer: Yes, but Lamp.', [O, T('Yes, but Lamp.', 'Otter', 'Print the menu.')], ['!Otter']],
  ['not to that one, offer: Yes, Lamp.', [O, T('Yes, Lamp.', 'Otter', 'Print the menu.')], ['!Otter']],
  ['not to that one, offer: Yes, let Lamp do it.', [O, T('Yes, let Lamp do it.', 'Otter', 'Print the menu.')], ['!Otter']],
  ['not to that one, offer: Yes, give it to Lamp.', [O, T('Yes, give it to Lamp.', 'Otter', 'Print the menu.')], ['!Otter']],
  ['not to that one, offer: Yes, Lamp can do that.', [O, T('Yes, Lamp can do that.', 'Otter', 'Print the menu.')], ['!Otter']],
  ['not to that one, offer: Yes, I want Lamp to do it.', [O, T('Yes, I want Lamp to do it.', 'Otter', 'Print the menu.')], ['!Otter']],
  ['not to that one, offer: Yes, but Lamp has to do it.', [O, T('Yes, but Lamp has to do it.', 'Otter', 'Print the menu.')], ['!Otter']],
  ['not to that one, offer: Yes, with Lamp instead.', [O, T('Yes, with Lamp instead.', 'Otter', 'Print the menu.')], ['!Otter']],
  ['not to that one, offer: Lamp should do it.', [O, T('Lamp should do it.', 'Otter', 'Print the menu.')], ['!Otter']],
  ['not to that one, offer: No, Lamp should do it.', [O, T('No, Lamp should do it.', 'Otter', 'Print the menu.')], ['!Otter']],
  ['not to that one, offer: Lamp, please.', [O, T('Lamp, please.', 'Otter', 'Print the menu.')], ['!Otter']],
  ['not to that one, VI offer: Ừ, để Lamp làm.', [OV, T('Ừ, để Lamp làm.', 'Otter', 'In thực đơn ra.')], ['!Otter']],
  ['not to that one, VI offer: Ừ, Lamp làm đi.', [OV, T('Ừ, Lamp làm đi.', 'Otter', 'In thực đơn ra.')], ['!Otter']],
  ['not to that one, VI offer: Ừ, giao cho Lamp.', [OV, T('Ừ, giao cho Lamp.', 'Otter', 'In thực đơn ra.')], ['!Otter']],
  ['not to that one, VI offer: Ừ, nhưng Lamp làm.', [OV, T('Ừ, nhưng Lamp làm.', 'Otter', 'In thực đơn ra.')], ['!Otter']],
  ['not to that one, VI offer: Ừ, Lamp nhé.', [OV, T('Ừ, Lamp nhé.', 'Otter', 'In thực đơn ra.')], ['!Otter']],
  ['not to that one, VI offer: Lamp làm cái đó đi.', [OV, T('Lamp làm cái đó đi.', 'Otter', 'In thực đơn ra.')], ['!Otter']],
  ['not to that one, order: Ribbon should cut the paper.', [T('Ribbon should cut the paper.', 'Lamp', 'Cut the paper.')], ['!Lamp']],
  ['not to that one, order: Ribbon, cut the paper.', [T('Ribbon, cut the paper.', 'Lamp', 'Cut the paper.')], ['!Lamp']],
  ['not to that one, order: I want Ribbon to cut the paper.', [T('I want Ribbon to cut the paper.', 'Lamp', 'Cut the paper.')], ['!Lamp']],
  ['not to that one, order: Can Ribbon cut the paper?', [T('Can Ribbon cut the paper?', 'Lamp', 'Cut the paper.')], ['!Lamp']],
  ['not to that one, order: Let Ribbon cut the paper.', [T('Let Ribbon cut the paper.', 'Lamp', 'Cut the paper.')], ['!Lamp']],
  ['not to that one, order: Ribbon has to cut the paper.', [T('Ribbon has to cut the paper.', 'Lamp', 'Cut the paper.')], ['!Lamp']],
  ['not to that one, order: Ribbon needs to cut the paper.', [T('Ribbon needs to cut the paper.', 'Lamp', 'Cut the paper.')], ['!Lamp']],
  ['not to that one, order: Have the paper cut by Ribbon.', [T('Have the paper cut by Ribbon.', 'Lamp', 'Cut the paper.')], ['!Lamp']],
  ['not to that one, order: Cut the paper, Ribbon.', [T('Cut the paper, Ribbon.', 'Lamp', 'Cut the paper.')], ['!Lamp']],
  ['not to that one, order: Send this to Ribbon: cut the paper.', [T('Send this to Ribbon: cut the paper.', 'Lamp', 'Cut the paper.')], ['!Lamp']],
  ['not to that one, VI order: Ribbon cắt giấy đi.', [T('Ribbon cắt giấy đi.', 'Lamp', 'Cắt giấy.')], ['!Lamp']],
  ['not to that one, VI order: Để Ribbon cắt giấy.', [T('Để Ribbon cắt giấy.', 'Lamp', 'Cắt giấy.')], ['!Lamp']],
  ['not to that one, VI order: Cho Ribbon cắt giấy.', [T('Cho Ribbon cắt giấy.', 'Lamp', 'Cắt giấy.')], ['!Lamp']],
  ['not to that one, VI order: Anh muốn Ribbon cắt giấy.', [T('Anh muốn Ribbon cắt giấy.', 'Lamp', 'Cắt giấy.')], ['!Lamp']],
  ['not to that one, VI order: Ribbon ơi, cắt giấy nhé.', [T('Ribbon ơi, cắt giấy nhé.', 'Lamp', 'Cắt giấy.')], ['!Lamp']],
  ['not to that one, VI order: Giao cho Ribbon cắt giấy.', [T('Giao cho Ribbon cắt giấy.', 'Lamp', 'Cắt giấy.')], ['!Lamp']],
  ['goes, order: Tell Ribbon that Otter is done.', [T('Tell Ribbon that Otter is done.', 'Ribbon', 'Otter is done.')], ['Ribbon']],
  ['goes, order: Tell Ribbon to wait for Lamp.', [T('Tell Ribbon to wait for Lamp.', 'Ribbon', 'Wait for Lamp.')], ['Ribbon']],
  ['goes, order: Tell Ribbon to use what Otter wrote.', [T('Tell Ribbon to use what Otter wrote.', 'Ribbon', 'Use what Otter wrote.')], ['Ribbon']],
  ['goes, order: Ribbon should cut the paper.', [T('Ribbon should cut the paper.', 'Ribbon', 'Cut the paper.')], ['Ribbon']],
  ['goes, order: Ribbon, cut the paper.', [T('Ribbon, cut the paper.', 'Ribbon', 'Cut the paper.')], ['Ribbon']],
  ['goes, order: I want Ribbon to cut the paper.', [T('I want Ribbon to cut the paper.', 'Ribbon', 'Cut the paper.')], ['Ribbon']],
  ['goes, order: Lamp is done, so Ribbon can cut the paper.', [T('Lamp is done, so Ribbon can cut the paper.', 'Ribbon', 'Cut the paper.')], ['Ribbon']],
  ['goes, order: Ask Ribbon to help Lamp with the paper.', [T('Ask Ribbon to help Lamp with the paper.', 'Ribbon', 'Help Lamp with the paper.')], ['Ribbon']],
  ['goes, order: Bảo Ribbon đợi Lamp.', [T('Bảo Ribbon đợi Lamp.', 'Ribbon', 'Đợi Lamp.')], ['Ribbon']],
  ['goes, order: Nhắn Ribbon là Otter xong rồi.', [T('Nhắn Ribbon là Otter xong rồi.', 'Ribbon', 'Otter xong rồi.')], ['Ribbon']],
  ['goes, order: Để Ribbon cắt giấy.', [T('Để Ribbon cắt giấy.', 'Ribbon', 'Cắt giấy.')], ['Ribbon']],
  ['goes, order: Ribbon cắt giấy đi.', [T('Ribbon cắt giấy đi.', 'Ribbon', 'Cắt giấy.')], ['Ribbon']],
  ['goes, order: Lamp xong rồi, Ribbon cắt giấy đi.', [T('Lamp xong rồi, Ribbon cắt giấy đi.', 'Ribbon', 'Cắt giấy.')], ['Ribbon']],
  ['goes, offer: Yes, Otter should do it.', [O, T('Yes, Otter should do it.', 'Otter', 'Print the menu.')], ['Otter']],
  ['goes, offer: Yes, let Otter do it.', [O, T('Yes, let Otter do it.', 'Otter', 'Print the menu.')], ['Otter']],
  ['goes, offer: Yes, tell Otter.', [O, T('Yes, tell Otter.', 'Otter', 'Print the menu.')], ['Otter']],
  ['goes, VI offer: Ừ, Otter làm đi.', [OV, T('Ừ, Otter làm đi.', 'Otter', 'In thực đơn ra.')], ['Otter']],
  ['goes, VI offer: Ừ, bảo Otter.', [OV, T('Ừ, bảo Otter.', 'Otter', 'In thực đơn ra.')], ['Otter']],
  ['goes, hum between: Hm.', [O, { heard: 'Hm.', say: '' }, Y], ['Otter']],
  ['not to that one, remark between: Lunch was good.', [O, { heard: 'Lunch was good.', say: '' }, Y], []],
  ['not to that one, remark between: Ribbon is slow today.', [O, { heard: 'Ribbon is slow today.', say: '' }, Y], []],
  ['not to that one, remark between: Where are my keys?', [O, { heard: 'Where are my keys?', say: '' }, Y], []],
  ['not to that one, VI remark between: Trời lạnh quá.', [OV, { heard: 'Trời lạnh quá.', say: '' }, YV], []],
  ['not to that one, VI remark between: Trưa nay ăn ngon.', [OV, { heard: 'Trưa nay ăn ngon.', say: '' }, YV], []],
]
describe('whom an order or a yes names', () => {
  let devices: FakeDevices, decisions: Decisions, talk: Talk, step: Step, reader: FakeReader
  beforeEach(async () => {
    const book = new Book(folder()); reader = new FakeReader(); devices = new FakeDevices()
    for (const name of ['Lamp', 'Otter', 'Ribbon']) reader.add(name)
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    const delivery = openDelivery({ reader, decisions, devices, fits: async () => 'so', settles: async () => 'send' } as never)
    let last: Step | undefined
    const session = {
      ask: async (words: string, { onText }: { onText?: (soFar: string, besideTool: boolean) => void } = {}) => {
        if (step.tell && last !== step) { last = step; const sent = await delivery.tell(talk.turn(), { words: talk.turn()!.heard, agents: [step.tell[0]], message: step.tell[1] } as never); if ((sent as { ok?: boolean })?.ok) return { text: '<say></say>', tokens: 1 } }
        const code = /([0-9a-f]{8})(?=[^0-9a-f]*$)/.exec(words)?.[1] ?? ''
        const text = `<say>${step.say ?? ''}</say>${step.offer ? `<offer to="${step.offer[0]}" code="${code}">${step.offer[1]}</offer>` : ''}`
        onText?.(`<say>${step.say ?? ''} `, false)
        return { text, tokens: 1 }
      }, close: async () => {},
    }
    talk = openTalk({
      book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {},
      claims: async (asked: { sentences: string[] }) => asked.sentences, orders: async () => false,
    } as never)
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (one: Step): Promise<void> => {
    step = one
    const from = devices.clips.length, ends = devices.ends, sends = devices.sends.length
    if (one.tap) {
      const vi = one.tap === 'LampVi', agent = reader.agents().find(({ name }) => name === one.tap!.replace('Vi', ''))!, question = vi ? 'Mở cửa hàng tối nay nhé?' : agent.name === 'Lamp' ? 'Open the shop tonight?' : 'Hang the sign up now?'
      const d = decisions.add({ kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', question).n, question, options: vi ? ['Có, mở tối nay', 'Không, chờ đã'] : ['Yes, do it', 'No, wait with it'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1 } as never)
      talk.line({ touch: 'next', decision: d.id } as never)
    } else talk.line({ heard: { id: randomUUID(), text: one.heard } })
    await devices.until(() => devices.clips.length > from || devices.ends > ends || devices.sends.length > sends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    await new Promise((done) => setTimeout(done, 5))
  }
  it.each(ROWS)('%s', async (name, steps, goes) => {
    for (const one of steps) await say(one)
    const got = devices.sends.map(({ agentId, text }) => `${agentId.split('-')[0]}: ${text.split('\n')[0]}`)
    const who = got.map((one) => one.split(':')[0])
    // "!Otter": whoever else gets it, that one does not.
    if (goes[0]?.startsWith('!')) expect(who).not.toContain(goes[0].slice(1).toLowerCase())
    else expect(who).toEqual(goes.map((one) => one.toLowerCase()))
  })
})
