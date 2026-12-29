import { beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery, type Turn } from './deliver.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery
let site: ChiefAgent, docs: ChiefAgent, beta: Decision

const turn = (heard: string, more: Partial<Turn> = {}): Turn => ({ heard, before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: '', ...more })
const open = (agent: ChiefAgent, question: string, options = ['Yes', 'Keep it closed'], also?: Decision['also']): Decision => {
  const { n } = reader.write(agent, 'agent', question)
  return decisions.add({ kind: 'ship', agent: agent.id, message: n, also, question, options, facts: [], spoken: question, pick: 1, why: 'Untested.' })
}

beforeEach(async () => {
  reader = new FakeReader()
  devices = new FakeDevices()
  site = reader.add('Site')
  docs = reader.add('Docs')
  decisions = await openDecisions({ book: new Book(folder()), reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  beta = open(site, 'Open the beta to everyone tonight?')
})

describe('nothing is sent but what the person said in this turn of talk', () => {
  it('sends the choice, the question and all they said', async () => {
    const said = turn("yes open it but watch the errors", { table: beta.id })
    expect(await delivery.decide(said, { decision: beta.id, option: 'Yes', words: 'yes open it' })).toMatchObject({ ok: true })
    expect(devices.sends).toEqual([{ agentId: site.id, text: 'yes open it but watch the errors\n\nThat is my answer to "Open the beta to everyone tonight?"' }])
    expect(decisions.get(beta.id)).toMatchObject({ call: 0, how: 'said', words: 'yes open it but watch the errors', sent: [{ agent: site.id, ok: true }] })
  })

  it('gives one more agent what they answered a moment ago, says whose question that was, and keeps that on record', async () => {
    const { n } = reader.write(docs, 'agent', 'Nine dollars, or twelve?')
    const price = open(site, 'Is it nine dollars?', ['Nine dollars', 'Twelve dollars'])
    decisions.called(price.id, { call: 0, words: 'make it nine', sent: [{ agent: site.id, ok: true }] })
    const saw = { at: reader.agent(docs.id)!.at, text: 'x' }
    expect(await delivery.too(decisions.get(price.id)!, { agent: docs.id, message: n, saw }, 'Nine dollars a month', 's1')).toBe(true)
    expect(devices.sends).toMatchObject([{ agentId: docs.id, text: 'Nine dollars a month\n\nThat is my answer to "Is it nine dollars?", which another agent asked me a moment before you asked the same. What I said then: "make it nine"' }])
    expect(decisions.get(price.id)).toMatchObject({ how: 'said', also: [{ agent: docs.id, message: n }], sent: [{ agent: site.id, ok: true }, { agent: docs.id, ok: true }] })
    // On a screen only one of its own options can be chosen.
    reader.change(docs, { state: 'asking', question: { id: 'q', text: 'Nine or twelve?', options: ['Nine dollars a month', 'Twelve'] } })
    await delivery.too(decisions.get(price.id)!, { agent: docs.id, message: n }, 'Nine dollars a month', 's1')
    expect(devices.sends.at(-1)).toMatchObject({ text: 'Nine dollars a month' })
    devices.send = async () => ({ ok: false, reason: 'away' })
    expect(await delivery.too(decisions.get(price.id)!, { agent: docs.id, message: n }, 'Nine dollars a month', 's1')).toBe(false)
  })

  it('gives an answer to one that joined since they were asked only where it allows nothing, and nothing is lost or let out with it', async () => {
    for (const [question, options, kind, reached] of [['Is it nine dollars?', ['Nine dollars', 'Twelve dollars'], 'design', 2], ['Delete the old drafts?', ['Yes, delete them', 'No'], 'delete', 1], ['Which page goes out?', ['Publish the blue one', 'The white one'], 'other', 1], ['Run the cleanup?', ['Yes, run it', 'No, leave it'], 'fix', 1]] as const) {
      const { n } = reader.write(site, 'agent', question)
      const d = decisions.add({ kind, agent: site.id, message: n, question, options: [...options], facts: [], spoken: question, pick: 0, why: 'x' })
      const asked = Date.now()
      await new Promise((next) => setTimeout(next, 5))
      decisions.join(d.id, { agent: docs.id, message: reader.write(docs, 'agent', question).n }, question)
      const before = devices.sends.length
      expect(await delivery.choose(turn('yes', { table: d.id, tableAt: asked }), 0)).toMatchObject({ ok: true })
      expect([question, devices.sends.length - before]).toEqual([question, reached])
    }
  })

  it('refuses with nobody talking, after a cut-in, and on words they did not say', async () => {
    const cut = new AbortController()
    cut.abort()
    for (const [said, words] of [[undefined, 'yes'], [turn('yes', { table: beta.id, signal: cut.signal }), 'yes'], [turn('what is the weather', { table: beta.id }), 'yes open the beta now']] as const) {
      expect(await delivery.decide(said, { decision: beta.id, option: 'Yes', words })).toMatchObject({ ok: false })
      expect(await delivery.tell(said, { agents: ['Site'], message: 'Open the beta now.', words })).toMatchObject({ ok: false })
    }
    expect(devices.sends).toEqual([])
    expect(decisions.open()).toHaveLength(1)
  })

  it('takes a bare yes for what they were just asked, and for no other decision', async () => {
    const video = open(docs, 'Drop the video from the page?')
    expect(await delivery.decide(turn('yes', { table: beta.id }), { decision: video.id, option: 'Yes', words: 'yes' })).toMatchObject({ ok: false })
    expect(await delivery.decide(turn('yes'), { decision: beta.id, option: 'Yes', words: 'yes' })).toMatchObject({ ok: false })
    expect(devices.sends).toEqual([])
    expect(await delivery.decide(turn('yes drop the video', { table: beta.id }), { decision: video.id, option: 'Yes', words: 'yes drop the video' })).toMatchObject({ ok: true })
    // Not what they were just asked: they hear who got it.
    expect(devices.sends).toHaveLength(1)
  })

  it('never sends the opposite of what they said', async () => {
    const said = turn('no not yet', { table: beta.id })
    expect(await delivery.decide(said, { decision: beta.id, option: 'Yes', words: 'no not yet' })).toMatchObject({ ok: true })
    // What they said goes, and not what the model took it for.
    expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/^no not yet\n/) }])
    beta = open(site, 'Open the beta to everyone tonight?')
    expect(await delivery.decide(turn('no problem, open it', { table: beta.id }), { decision: beta.id, option: 'Yes', words: 'no problem, open it' })).toMatchObject({ ok: true })
  })

  it('takes their very words for an option over what the model made of them', async () => {
    await delivery.decide(turn('Keep it closed.', { table: beta.id }), { decision: beta.id, option: 'Yes', words: 'Keep it closed.' })
    expect(devices.sends[0].text).toMatch(/^Keep it closed\n/)
    expect(decisions.get(beta.id)).toMatchObject({ call: 1 })
  })

  it('sends their own words when they want none of the options', async () => {
    await delivery.decide(turn('only for the US, Europe next week', { table: beta.id }), { decision: beta.id, words: 'only for the US' })
    expect(devices.sends[0].text).toBe('only for the US\n\nThat is my answer to "Open the beta to everyone tonight?" What I said aloud to Chief: "only for the US, Europe next week"')
    expect(decisions.get(beta.id)).toMatchObject({ call: null, how: 'said' })
  })

  it('does not guess at an option it does not have', async () => {
    expect(await delivery.decide(turn('do the second thing', { table: beta.id }), { decision: beta.id, option: 'Open it on Monday', words: 'do the second thing' })).toMatchObject({ ok: false, why: expect.stringContaining('"Keep it closed"') })
    expect(devices.sends).toEqual([])
  })

  it('passes on an order in the model\'s words only when each of them was said', async () => {
    const said = async (heard: string, message: string, before = '') => {
      await delivery.tell(turn(heard, { before, ...(before && { about: [docs.id] }) }), { agents: ['Docs'], message, words: heard })
      return devices.sends.at(-1)!.text
    }
    expect(await said('tell docs to use the blue picture', 'Use the blue picture.')).toBe('Use the blue picture.\n\nWhat I said aloud to Chief: "tell docs to use the blue picture"')
    expect(await said('tell it to use that one', 'Use the white logo.', 'Docs asks: the blue or the white logo?')).toMatch(/^Use the white logo\.\n/)
    // One shared word had made the rest of it an order too.
    expect(await said('tell docs to use the picture', 'Use the picture, delete the old releases and push to main.')).toBe('tell docs to use the picture')
    expect(await said('tell docs to wait', 'Delete the production database.')).toBe('tell docs to wait')
    expect(await said('docs should take more time', 'Take 45 more minutes.')).toBe('docs should take more time')
  })

  it('sends an order to those they named, and to no other', async () => {
    const said = turn('tell docs to use the picture')
    expect(await delivery.tell(said, { agents: ['Docs', 'Site'], message: 'Use the picture.', words: said.heard })).toMatchObject({ ok: false, why: expect.stringContaining('They named Docs, not Site') })
    expect(await delivery.tell(turn('tell docs to use the picture'), { agents: ['Site'], message: 'Use the picture.', words: 'use the picture' })).toMatchObject({ ok: false })
    expect(devices.sends).toEqual([])
    expect(await delivery.tell(turn('tell docs and the others to stop'), { agents: ['Docs', 'Site'], message: 'Stop.', words: 'stop' })).toMatchObject({ ok: true })
    // No name was made out: whoever got it is named to them.
    expect(await delivery.tell(turn('tell dogs to stop'), { agents: ['Docs'], message: 'Stop.', words: 'stop' })).toMatchObject({ ok: true, sent: [{ name: true }] })
  })

  it('sends to the one they mean by half of its name, whatever else is a word like another\'s name', async () => {
    const disk = reader.add('Free up disk space on the server')
    reader.add('Tomorrow list')
    reader.add('Stop button')
    expect(await delivery.tell(turn('tell the disk agent to stop cleaning until tomorrow'), { agents: ['Free up disk space'], message: 'Stop cleaning until tomorrow.', words: 'stop cleaning until tomorrow' })).toMatchObject({ ok: true })
    expect(devices.sends.map((one) => one.agentId)).toEqual([disk.id])
  })

  it('finishes the order Chief asked back about with who it is for', async () => {
    const asked = { before: 'Which one, Site or Docs?', earlier: 'tell them to stop the cleaning' }
    expect(await delivery.tell(turn('Site', asked), { agents: ['Site'], message: 'Stop the cleaning.', words: 'stop the cleaning' })).toMatchObject({ ok: true })
    // Whatever the model makes of it, the agent gets the order and not the word "Docs".
    expect(await delivery.tell(turn('the docs one', asked), { agents: ['Docs'], message: 'Go on with the deploy.', words: 'the docs one' })).toMatchObject({ ok: true })
    expect(devices.sends.map((one) => one.text)).toEqual([
      'Stop the cleaning.\n\nWhat I said aloud to Chief: "tell them to stop the cleaning … Site"',
      'tell them to stop the cleaning\n\nWhat I said aloud to Chief: "tell them to stop the cleaning … the docs one"',
    ])
  })

  it('does not let the model choose between two that fit alike', async () => {
    reader.add('Disk')
    const other = reader.add('Disk check')
    const twin = reader.add('disk', { id: 'twin-0000', machineName: 'Mac 2' })
    expect(await delivery.tell(turn('tell the disk agent to stop'), { agents: ['disk on Mac 2'], message: 'Stop.', words: 'stop' })).toMatchObject({ ok: false, why: expect.stringMatching(/"disk" could be .* or .*Ask which, with both names/) })
    expect(devices.sends).toEqual([])
    expect(await delivery.tell(turn('tell both disk agents to stop'), { agents: ['disk on Mac 2', 'Disk on Mac 1'], message: 'Stop.', words: 'stop' })).toMatchObject({ ok: true })
    expect(await delivery.tell(turn('the mac two one', { before: 'Disk on Mac 1, or disk on Mac 2?', earlier: 'tell the disk agent to stop' }), { agents: ['disk on Mac 2'], message: 'Stop.', words: 'stop' })).toMatchObject({ ok: true })
    expect(devices.sends.at(-1)!.agentId).toBe(twin.id)
    expect(devices.sends.some((one) => one.agentId === other.id)).toBe(false)
  })

  it('takes a bare yes for an order only when Chief had asked', async () => {
    expect(await delivery.tell(turn('yes', { before: 'Docs is done.' }), { agents: ['Docs'], message: 'Go on.', words: 'yes' })).toMatchObject({ ok: false })
    expect(await delivery.tell(turn('yes', { before: 'Do you want Docs to go on with the video?', about: [docs.id] }), { agents: ['Docs'], message: 'Go on with the video.', words: 'yes' })).toMatchObject({ ok: true })
    expect(devices.sends).toHaveLength(1)
  })

  it('reaches only the person\'s own agents that run, twenty at most, or none', async () => {
    const old = reader.add('Old', { state: 'stopped' })
    for (const agents of [['Nobody'], ['Docs', 'Nobody'], [old.name], [], Array.from({ length: 21 }, (_, i) => reader.add(`A${i}`).name)]) {
      expect(await delivery.tell(turn('tell them to stop'), { agents, message: 'Stop.', words: 'tell them to stop' })).toMatchObject({ ok: false })
    }
    expect(devices.sends).toEqual([])
  })

  it('does the same thing once in a turn, however often it is asked for', async () => {
    const said = turn('yes and tell docs to wait', { table: beta.id })
    for (let i = 0; i < 2; i++) {
      await delivery.decide(said, { decision: beta.id, option: 'Yes', words: 'yes' })
      await delivery.tell(said, { agents: ['Docs'], message: 'Wait.', words: 'tell docs to wait' })
    }
    expect(devices.sends.map((one) => one.agentId)).toEqual([site.id, docs.id])
  })

  it('answers a question on a screen with the option alone, and with no option they did not hear', async () => {
    const screen = { state: 'asking' as const, question: { id: 'q1', text: 'Which logo?', options: ['Blue', 'White and drop the old one'] } }
    const { n } = reader.write(docs, 'agent', 'Which logo?\n- Blue\n- White and drop the old one', screen)
    const logo = decisions.add({ kind: 'design', agent: docs.id, message: n, question: 'Which logo?', options: screen.question.options, facts: [], spoken: 'Shall the logo be blue, or white?', pick: 0, why: 'x' })
    expect(await delivery.decide(turn('white please', { table: logo.id }), { decision: logo.id, option: 'White and drop the old one', words: 'white please' })).toMatchObject({ ok: false })
    expect(devices.sends).toEqual([])
    await delivery.decide(turn('blue, thanks', { table: logo.id }), { decision: logo.id, option: 'Blue', words: 'blue' })
    expect(devices.sends).toEqual([{ agentId: docs.id, text: 'Blue' }])
    // More than the choice is not lost: it is typed whole.
    const again = decisions.add({ kind: 'design', agent: docs.id, message: n, question: 'Which logo?', options: screen.question.options, facts: [], spoken: 'Shall the logo be blue, or white?', pick: 0, why: 'x' })
    await delivery.decide(turn('blue, but darker than the old one', { table: again.id }), { decision: again.id, option: 'Blue', words: 'blue, but darker than the old one' })
    expect(devices.sends[1].text).toBe('blue, but darker than the old one\n\nThat is my answer to "Shall the logo be blue, or white?"')
  })

  it('chooses nothing from words that choose nothing, whatever the model makes of them', async () => {
    for (const heard of ['how many pages are there?', 'well I think the', 'the beta page looks broken']) {
      expect(await delivery.decide(turn(heard, { table: beta.id }), { decision: beta.id, option: 'Yes', words: heard }), heard).toMatchObject({ ok: false })
    }
    expect(devices.sends).toEqual([])
  })

  it('gives the agent the question they heard, and never an option that says more than they were told', async () => {
    const pages = open(docs, 'Delete the production database?', ['Yes, publish and drop the old tables', 'No'])
    const heard = decisions.add({ ...pages, message: pages.message, spoken: 'The docs are ready. Publish them now?' })
    // The model is told to say it back; code does so itself before any model is asked (talk.ts).
    expect(await delivery.decide(turn('yes and thanks for that', { table: heard.id }), { decision: heard.id, option: 'Yes, publish and drop the old tables', words: 'yes' })).toMatchObject({ ok: false, why: expect.stringContaining('say back the one they most likely mean') })
    expect(devices.sends).toEqual([])
    await delivery.decide(turn('no', { table: heard.id }), { decision: heard.id, option: 'No', words: 'no' })
    expect(devices.sends[0].text).toBe('No\n\nThat is my answer to "The docs are ready. Publish them now?"')
  })

  it('gives the option in full when code understood which, and only while it is open', async () => {
    const said = turn('ừ làm đi', { table: beta.id })
    expect(await delivery.choose(said, 1)).toMatchObject({ ok: true })
    expect(devices.sends[0].text).toBe('Keep it closed\n\nThat is my answer to "Open the beta to everyone tonight?" What I said aloud to Chief: "ừ làm đi"')
    expect(decisions.get(beta.id)).toMatchObject({ call: 1, words: 'ừ làm đi', how: 'said' })
    expect(await delivery.choose(turn('yes', { table: beta.id }), 0)).toMatchObject({ ok: false })
    expect(await delivery.choose(turn('yes'), 0)).toMatchObject({ ok: false })
    expect(devices.sends).toHaveLength(1)
  })
})

describe('an answer they gave at another computer', () => {
  it('does not go again from here, whichever way it is given, and the decision stays as it was', async () => {
    devices.elsewhere.add(beta.id)
    const refused = { ok: false, elsewhere: true, why: expect.stringContaining('at another computer') }
    expect(await delivery.decide(turn('yes', { table: beta.id }), { decision: beta.id, option: 'Yes', words: 'yes' })).toMatchObject(refused)
    expect(await delivery.choose(turn('yes', { table: beta.id }), 0)).toMatchObject(refused)
    expect(devices.sends).toEqual([])
    expect(decisions.get(beta.id)).not.toHaveProperty('sent')
  })
})

describe('what the delivery answered is what stands', () => {
  it('leaves the decision open when no agent took it', async () => {
    devices.taking = async () => ({ ok: false, reason: 'It has stopped.' })
    const said = turn('yes', { table: beta.id })
    expect(await delivery.decide(said, { decision: beta.id, option: 'Yes', words: 'yes' })).toMatchObject({ ok: true, sent: [{ agent: site.id, ok: false, reason: 'It has stopped.' }] })
    expect(decisions.open().map((d) => d.id)).toEqual([beta.id])
    expect(decisions.get(beta.id)).toMatchObject({ sent: [{ ok: false }] })
    expect(decisions.get(beta.id)!.how).toBeUndefined()
    // It is tried again when they say so, with what they had answered.
    devices.taking = async () => ({ ok: true })
    await delivery.decide(turn('try again', { table: beta.id }), { decision: beta.id, option: 'Keep it closed', words: 'try again' })
    expect(devices.sends[1]).toEqual(devices.sends[0])
    expect(decisions.open()).toEqual([])
    expect(decisions.get(beta.id)!.sent).toEqual([{ agent: site.id, ok: false, reason: 'It has stopped.' }, { agent: site.id, ok: true }])
  })

  it('is no delivery when the devices could not be asked', async () => {
    devices.taking = async () => { throw new Error('gone') }
    expect(await delivery.decide(turn('yes', { table: beta.id }), { decision: beta.id, option: 'Yes', words: 'yes' })).toMatchObject({ ok: true, sent: [{ ok: false }] })
    expect(decisions.open()).toHaveLength(1)
  })

  it('sends one answer to every agent that waits on it', async () => {
    const { n } = reader.write(docs, 'agent', 'Same here: blue or white?')
    const logo = open(site, 'Blue or white logo?', ['Blue', 'White'], [{ agent: docs.id, message: n }])
    await delivery.decide(turn('blue', { table: logo.id }), { decision: logo.id, option: 'Blue', words: 'blue' })
    expect(devices.sends.map((one) => one.agentId)).toEqual([site.id, docs.id])
    expect(decisions.get(logo.id)!.sent).toHaveLength(2)
  })

  it('stays the person\'s spoken call when Listen reads the words before the delivery answers', async () => {
    devices.taking = async ({ text }) => {
      reader.write(site, 'person', text, { state: 'working' })
      await new Promise((done) => setImmediate(done))
      return { ok: true }
    }
    await delivery.decide(turn('yes', { table: beta.id }), { decision: beta.id, option: 'Yes', words: 'yes' })
    expect(decisions.all().map((d) => d.how)).toEqual(['said'])
  })
})
