/** A name of an agent that is a word of the order itself, "tell it to update the docs", keeps nothing back, and "everybody", "the others" are for all of those. Made-up words only. */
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
const ROWS: Row[] = [
  ["THING it: Tell it to update the docs too.", [{ heard: 'What is Shop at?', say: 'Shop has the new header ready.' }, { heard: "Tell it to update the docs too.", say: "All right.", tell: ["Shop", "Update the docs too."] }], ["Shop"]],
  ["THING it: Good, then it should write that in the docs.", [{ heard: 'What is Shop at?', say: 'Shop has the new header ready.' }, { heard: "Good, then it should write that in the docs.", say: "All right.", tell: ["Shop", "Write that in the docs."] }], ["Shop"]],
  ["THING it: Tell it to put a link to the docs in the header.", [{ heard: 'What is Shop at?', say: 'Shop has the new header ready.' }, { heard: "Tell it to put a link to the docs in the header.", say: "All right.", tell: ["Shop", "Put a link to the docs in the header."] }], ["Shop"]],
  ["THING it: Tell it to use a picture of a garden.", [{ heard: 'What is Shop at?', say: 'Shop has the new header ready.' }, { heard: "Tell it to use a picture of a garden.", say: "All right.", tell: ["Shop", "Use a picture of a garden."] }], ["Shop"]],
  ["THING it: Tell it to put the shop hours on the menu.", [{ heard: 'What is Bakery at?', say: 'Bakery has the menu ready.' }, { heard: "Tell it to put the shop hours on the menu.", say: "All right.", tell: ["Bakery", "Put the shop hours on the menu."] }], ["Bakery"]],
  ["THING it: Tell it the garden is closed on Monday.", [{ heard: 'What is Bakery at?', say: 'Bakery has the menu ready.' }, { heard: "Tell it the garden is closed on Monday.", say: "All right.", tell: ["Bakery", "The garden is closed on Monday."] }], ["Bakery"]],
  ["THING it: Bảo nó cập nhật docs luôn.", [{ heard: 'Shop đang làm gì?', say: 'Shop làm xong phần đầu trang rồi.' }, { heard: "Bảo nó cập nhật docs luôn.", say: "Được.", tell: ["Shop", "Cập nhật docs luôn."] }], ["Shop"]],
  ["THING it: Bảo nó thêm hình cái garden.", [{ heard: 'Shop đang làm gì?', say: 'Shop làm xong phần đầu trang rồi.' }, { heard: "Bảo nó thêm hình cái garden.", say: "Được.", tell: ["Shop", "Thêm hình cái garden."] }], ["Shop"]],
  ["THING named: Tell Shop to update the docs.", [{ heard: "Tell Shop to update the docs.", say: "All right.", tell: ["Shop", "Update the docs."] }], ["Shop"]],
  ["THING named: Tell Bakery to put the shop hours on the menu.", [{ heard: "Tell Bakery to put the shop hours on the menu.", say: "All right.", tell: ["Bakery", "Put the shop hours on the menu."] }], ["Bakery"]],
  ["THING named: Ask Docs to describe the shop page.", [{ heard: "Ask Docs to describe the shop page.", say: "All right.", tell: ["Docs", "Describe the shop page."] }], ["Docs"]],
  ["THING named: Bảo Shop cập nhật docs.", [{ heard: "Bảo Shop cập nhật docs.", say: "Được.", tell: ["Shop", "Cập nhật docs."] }], ["Shop"]],
  ["MANY: Tell everyone to stop for now.", [{ heard: "Tell everyone to stop for now.", say: "All right.", tell: ["Shop,Docs,Garden,Bakery", "Stop for now."] }], ["Shop", "Docs", "Garden", "Bakery"]],
  ["MANY: Tell them all to save their work.", [{ heard: "Tell them all to save their work.", say: "All right.", tell: ["Shop,Docs,Garden,Bakery", "Save your work."] }], ["Shop", "Docs", "Garden", "Bakery"]],
  ["MANY: Everybody, save your work.", [{ heard: "Everybody, save your work.", say: "All right.", tell: ["Shop,Docs,Garden,Bakery", "Save your work."] }], ["Shop", "Docs", "Garden", "Bakery"]],
  ["MANY: Bảo tất cả dừng lại chút.", [{ heard: "Bảo tất cả dừng lại chút.", say: "Được.", tell: ["Shop,Docs,Garden,Bakery", "Dừng lại chút."] }], ["Shop", "Docs", "Garden", "Bakery"]],
  ["MANY: Tell Shop and Docs to wait.", [{ heard: "Tell Shop and Docs to wait.", say: "All right.", tell: ["Shop,Docs", "Wait."] }], ["Shop", "Docs"]],
  ["MANY: Bảo Shop với Docs đợi chút.", [{ heard: "Bảo Shop với Docs đợi chút.", say: "Được.", tell: ["Shop,Docs", "Đợi chút."] }], ["Shop", "Docs"]],
  ["MANY: Tell everyone but Docs to stop.", [{ heard: "Tell everyone but Docs to stop.", say: "All right.", tell: ["Shop,Garden,Bakery", "Stop."] }], ["Shop", "Garden", "Bakery"]],
  ["MANY: Tell the others to wait for Shop.", [{ heard: "Tell the others to wait for Shop.", say: "All right.", tell: ["Docs,Garden,Bakery", "Wait for Shop."] }], ["Docs", "Garden", "Bakery"]],
  ["MANY: Bảo mấy đứa kia đợi Shop.", [{ heard: "Bảo mấy đứa kia đợi Shop.", say: "Được.", tell: ["Docs,Garden,Bakery", "Đợi Shop."] }], ["Docs", "Garden", "Bakery"]],
  ["NO NAME: Use the blue one.", [{ heard: 'What is Shop at?', say: 'Shop has the new header ready.' }, { heard: "Use the blue one.", say: "All right.", tell: ["Shop", "Use the blue one."] }], ["Shop"]],
  ["NO NAME: Make the title bigger, please.", [{ heard: 'What is Shop at?', say: 'Shop has the new header ready.' }, { heard: "Make the title bigger, please.", say: "All right.", tell: ["Shop", "Make the title bigger."] }], ["Shop"]],
  ["NO NAME: Looks good, go on.", [{ heard: 'What is Shop at?', say: 'Shop has the new header ready.' }, { heard: "Looks good, go on.", say: "All right.", tell: ["Shop", "Looks good, go on."] }], ["Shop"]],
  ["NO NAME: Dùng màu xanh đi.", [{ heard: 'Shop đang làm gì?', say: 'Shop làm xong phần đầu trang rồi.' }, { heard: "Dùng màu xanh đi.", say: "Được.", tell: ["Shop", "Dùng màu xanh."] }], ["Shop"]],
  ["NO NAME: Được rồi, làm tiếp đi.", [{ heard: 'Shop đang làm gì?', say: 'Shop làm xong phần đầu trang rồi.' }, { heard: "Được rồi, làm tiếp đi.", say: "Được.", tell: ["Shop", "Làm tiếp."] }], ["Shop"]],
]
describe('names that are words', () => {
  let devices: FakeDevices, decisions: Decisions, talk: Talk, step: Step, reader: FakeReader
  beforeEach(async () => {
    const book = new Book(folder()); reader = new FakeReader(); devices = new FakeDevices()
    for (const name of ['Shop', 'Docs', 'Garden', 'Bakery']) reader.add(name)
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    const delivery = openDelivery({ reader, decisions, devices, fits: async () => 'so', settles: async () => 'send' } as never)
    let last: Step | undefined
    const session = {
      ask: async (words: string, { onText }: { onText?: (soFar: string, besideTool: boolean) => void } = {}) => {
        if (step.tell && last !== step) { last = step; const sent = await delivery.tell(talk.turn(), { words: talk.turn()!.heard, agents: step.tell[0].split(','), message: step.tell[1] } as never); if ((sent as { ok?: boolean })?.ok) return { text: '<say></say>', tokens: 1 } }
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
    else expect([...who].sort()).toEqual(goes.map((one) => one.toLowerCase()).sort())
  })
})
