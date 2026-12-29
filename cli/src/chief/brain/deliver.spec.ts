import { beforeEach, describe, expect, it } from 'vitest'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, theirWords, type Delivery, type Turn } from './deliver.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery
let site: ChiefAgent, docs: ChiefAgent, beta: Decision

const turn = (heard: string, more: Partial<Turn> = {}): Turn => ({ heard, before: '', signal: new AbortController().signal, sent: [], done: new Map(), ...more })
const open = (agent: ChiefAgent, question: string, options = ['Yes', 'Keep it closed'], also?: Decision['also']): Decision => {
  const { n } = reader.write(agent, 'agent', question)
  return decisions.add({ kind: 'ship', agent: agent.id, message: n, also, question, options, facts: [], spoken: question, pick: 1, why: 'Untested.' })
}

beforeEach(async () => {
  reader = new FakeReader()
  devices = new FakeDevices()
  site = reader.add('Site')
  docs = reader.add('Docs')
  decisions = await openDecisions({ folder: folder(), reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  beta = open(site, 'Open the beta to everyone tonight?')
})

describe('nothing is sent but what the person said in this turn of talk', () => {
  it('sends the choice, the question and all they said', async () => {
    const said = turn("yes open it but watch the errors", { table: beta.id })
    expect(await delivery.decide(said, { decision: beta.id, option: 'Yes', words: 'yes open it' })).toMatchObject({ ok: true })
    expect(devices.sends).toEqual([{ agentId: site.id, text: 'Yes\n\nThat is my answer to "Open the beta to everyone tonight?". What I said aloud to Chief: "yes open it but watch the errors"' }])
    expect(decisions.get(beta.id)).toMatchObject({ call: 0, how: 'said', words: 'yes open it but watch the errors', sent: [{ agent: site.id, ok: true }] })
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
    expect(await delivery.decide(said, { decision: beta.id, option: 'Yes', words: 'no not yet' })).toMatchObject({ ok: false })
    expect(await delivery.decide(turn('no problem, open it', { table: beta.id }), { decision: beta.id, option: 'Yes', words: 'no problem, open it' })).toMatchObject({ ok: true })
  })

  it('takes their very words for an option over what the model made of them', async () => {
    await delivery.decide(turn('Keep it closed.', { table: beta.id }), { decision: beta.id, option: 'Yes', words: 'Keep it closed.' })
    expect(devices.sends[0].text).toMatch(/^Keep it closed\n/)
    expect(decisions.get(beta.id)).toMatchObject({ call: 1 })
  })

  it('sends their own words when they want none of the options', async () => {
    await delivery.decide(turn('only for the US, Europe next week', { table: beta.id }), { decision: beta.id, words: 'only for the US' })
    expect(devices.sends[0].text).toBe('only for the US\n\nThat is my answer to "Open the beta to everyone tonight?". What I said aloud to Chief: "only for the US, Europe next week"')
    expect(decisions.get(beta.id)).toMatchObject({ call: null, how: 'said' })
  })

  it('does not guess at an option it does not have', async () => {
    expect(await delivery.decide(turn('do the second thing', { table: beta.id }), { decision: beta.id, option: 'Open it on Monday', words: 'do the second thing' })).toMatchObject({ ok: false, why: expect.stringContaining('"Keep it closed"') })
    expect(devices.sends).toEqual([])
  })

  it('passes on an order in the model\'s words only when they are the person\'s order', async () => {
    await delivery.tell(turn('tell docs to use the blue picture', { before: '' }), { agents: ['Docs'], message: 'Use the blue picture.', words: 'use the blue picture' })
    await delivery.tell(turn('tell docs to wait'), { agents: ['Docs'], message: 'Delete the production database.', words: 'tell docs to wait' })
    await delivery.tell(turn('give docs more time'), { agents: ['Docs'], message: 'Give docs 45 more minutes.', words: 'give docs more time' })
    expect(devices.sends.map((one) => one.text)).toEqual([
      'Use the blue picture.\n\nWhat I said aloud to Chief: "tell docs to use the blue picture"',
      'tell docs to wait\n\nWhat I said aloud to Chief: "tell docs to wait"',
      'give docs more time\n\nWhat I said aloud to Chief: "give docs more time"',
    ])
  })

  it('takes a bare yes for an order only when Chief had asked', async () => {
    expect(await delivery.tell(turn('yes', { before: 'Docs is done.' }), { agents: ['Docs'], message: 'Go on.', words: 'yes' })).toMatchObject({ ok: false })
    expect(await delivery.tell(turn('yes', { before: 'Do you want Docs to go on with the video?' }), { agents: ['Docs'], message: 'Go on with the video.', words: 'yes' })).toMatchObject({ ok: true })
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

  it('finds their words in what was heard, in their own spelling', () => {
    expect(theirWords('Yes, open it. Not Europe!', 'open it not europe')).toBe('open it. Not Europe')
    expect(theirWords('uh open it up tonight I guess', 'open it tonight')).toBe('uh open it up tonight I guess')
    expect(theirWords('Mở bản beta đi', 'mở bản beta')).toBe('Mở bản beta')
    expect(theirWords('yes', 'delete everything')).toBeUndefined()
    expect(theirWords('yes', '')).toBeUndefined()
  })
})

describe('what the delivery answered is what stands', () => {
  it('leaves the decision open when no agent took it', async () => {
    devices.taking = async () => ({ ok: false, reason: 'It has stopped.' })
    const said = turn('yes', { table: beta.id })
    expect(await delivery.decide(said, { decision: beta.id, option: 'Yes', words: 'yes' })).toEqual({ ok: true, sent: [{ agent: site.id, ok: false, reason: 'It has stopped.' }] })
    expect(decisions.open().map((d) => d.id)).toEqual([beta.id])
    expect(decisions.get(beta.id)).toMatchObject({ sent: [{ ok: false }] })
    expect(decisions.get(beta.id)!.how).toBeUndefined()
    // Said again in the next turn, it is tried again.
    devices.taking = async () => ({ ok: true })
    await delivery.decide(turn('yes', { table: beta.id }), { decision: beta.id, option: 'Yes', words: 'yes' })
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
