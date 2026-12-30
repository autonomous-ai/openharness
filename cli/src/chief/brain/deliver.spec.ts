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
  beta = open(site, 'Open the beta to the testers tonight?')
})

describe('nothing is sent but what the person said in this turn of talk', () => {
  it('sends the choice, the question and all they said', async () => {
    const said = turn("yes open it but watch the errors", { table: beta.id })
    expect(await delivery.decide(said, { decision: beta.id, option: 'Yes', words: 'yes open it' })).toMatchObject({ ok: true })
    expect(devices.sends).toEqual([{ agentId: site.id, text: 'yes open it but watch the errors\n\nThat is my answer to "Open the beta to the testers tonight?"' }])
    expect(decisions.get(beta.id)).toMatchObject({ call: 0, how: 'said', words: 'yes open it but watch the errors', sent: [{ agent: site.id, ok: true }] })
  })

  it('gives nothing to one that joined since they were asked: they are asked in one breath whether it goes for that one too', async () => {
    for (const [question, options, spoken] of [['Is it nine dollars?', ['Nine dollars', 'Twelve dollars'], 'Docs asks the same: nine dollars too?'], ['Run the cleanup?', ['Yes, run it', 'No, leave it'], 'Docs asks the same: run it too?']] as const) {
      const { n } = reader.write(site, 'agent', question)
      const d = decisions.add({ kind: 'design', agent: site.id, message: n, question, options: [...options], facts: ['Is it tested? Yes.'], spoken: question, pick: 1, why: 'x', yes: 0, no: 1 })
      const asked = Date.now()
      await new Promise((next) => setTimeout(next, 5))
      const joined = reader.write(docs, 'agent', question)
      decisions.join(d.id, { agent: docs.id, message: joined.n }, question)
      devices.sends.length = 0
      expect(await delivery.choose(turn('yes', { table: d.id, tableAt: asked }), 0)).toMatchObject({ ok: true })
      expect(devices.sends.map((one) => one.agentId)).toEqual([site.id])
      const left = decisions.open().find((one) => one.agent === docs.id)!
      expect(left).toMatchObject({ message: joined.n, spoken, yes: 0, options, facts: ['What did they say to Site? "yes"', 'Is it tested? Yes.'] })
      expect(left).not.toHaveProperty('no')
      decisions.close(left.id, 'moved_on')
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
    beta = open(site, 'Open the beta to the testers tonight?')
    expect(await delivery.decide(turn('no problem, open it', { table: beta.id }), { decision: beta.id, option: 'Yes', words: 'no problem, open it' })).toMatchObject({ ok: true })
  })

  it('takes their very words for an option over what the model made of them', async () => {
    await delivery.decide(turn('Keep it closed.', { table: beta.id }), { decision: beta.id, option: 'Yes', words: 'Keep it closed.' })
    expect(devices.sends[0].text).toMatch(/^Keep it closed\n/)
    expect(decisions.get(beta.id)).toMatchObject({ call: 1 })
  })

  it('sends their own words when they want none of the options', async () => {
    await delivery.decide(turn('only for the US, Europe next week', { table: beta.id }), { decision: beta.id, words: 'only for the US' })
    expect(devices.sends[0].text).toBe('only for the US\n\nThat is my answer to "Open the beta to the testers tonight?" What I said aloud to Chief: "only for the US, Europe next week"')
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
    expect(await said('tell docs to use the picture', 'Use the picture, delete the old releases and push to main.')).toBe('Use the picture.\n\nWhat I said aloud to Chief: "tell docs to use the picture"')
    expect(await said('tell docs to wait', 'Delete the production database.')).toBe('Wait.\n\nWhat I said aloud to Chief: "tell docs to wait"')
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
    const desk = reader.add('Cut back desk plants on the server')
    reader.add('Tomorrow list')
    reader.add('Stop button')
    expect(await delivery.tell(turn('tell the desk agent to stop cleaning until tomorrow'), { agents: ['Cut back desk plants'], message: 'Stop cleaning until tomorrow.', words: 'stop cleaning until tomorrow' })).toMatchObject({ ok: true })
    expect(devices.sends.map((one) => one.agentId)).toEqual([desk.id])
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
    reader.add('Desk')
    const other = reader.add('Desk check')
    const twin = reader.add('desk', { id: 'twin-0000', machineName: 'Mac 2' })
    expect(await delivery.tell(turn('tell the desk agent to stop'), { agents: ['desk on Mac 2'], message: 'Stop.', words: 'stop' })).toMatchObject({ ok: false, why: expect.stringMatching(/"desk" could be .* or .*Ask which, with both names/) })
    expect(devices.sends).toEqual([])
    expect(await delivery.tell(turn('tell both desk agents to stop'), { agents: ['desk on Mac 2', 'Desk on Mac 1'], message: 'Stop.', words: 'stop' })).toMatchObject({ ok: true })
    expect(await delivery.tell(turn('the mac two one', { before: 'Desk on Mac 1, or desk on Mac 2?', earlier: 'tell the desk agent to stop' }), { agents: ['desk on Mac 2'], message: 'Stop.', words: 'stop' })).toMatchObject({ ok: true })
    expect(devices.sends.at(-1)!.agentId).toBe(twin.id)
    expect(devices.sends.some((one) => one.agentId === other.id)).toBe(false)
  })

  // "They named camera, not the PM": they were asked which agent should check the camera, right after "Sent to the PM!" (2026-12-30).
  it('"tell it" is the one just spoken of, also where another is called as the thing it should look at', async () => {
    const camera = reader.add('camera'), words = 'Yeah. Tell tell it to check the camera, microphone, and speaker.', message = 'Check the camera, microphone, and speaker.'
    expect(await delivery.tell(turn(words, { about: [docs.id] }), { agents: ['Docs'], message, words })).toMatchObject({ ok: true })
    expect(await delivery.tell(turn('bảo nó kiểm tra camera đi', { about: [docs.id] }), { agents: ['Docs'], message: 'Kiểm tra camera đi.', words: 'bảo nó kiểm tra camera đi' })).toMatchObject({ ok: true })
    expect(devices.sends.map((one) => one.agentId)).toEqual([docs.id, docs.id])
    // Named before it, that is "it"; and with several just spoken of, or another one than the model means, nobody can tell.
    for (const [heard, about, agents] of [['How is camera? Tell it to wait.', [docs.id], ['Docs']], ['tell it to check the camera', [docs.id, site.id], ['Docs']], ['tell it to check the camera', [site.id], ['Docs']], ['tell Site to check the camera', [docs.id], ['Docs']], ['check the camera', [docs.id], ['Docs']]] as const) {
      expect(await delivery.tell(turn(heard, { about: [...about] }), { agents: [...agents], message: 'Check the camera.', words: heard }), heard).toMatchObject({ ok: false })
    }
    expect(devices.sends.some((one) => one.agentId === camera.id)).toBe(false)
  })

  // It got "Can you ask the lamp PM to look at the speaker?", and was that lamp PM (2026-12-30).
  it('is told what to do, and not to ask itself, where the model passes the whole sentence on', async () => {
    const told = async (heard: string): Promise<string> => { await delivery.tell(turn(heard), { agents: ['Docs'], message: heard, words: heard }); return devices.sends.at(-1)!.text }
    for (const [heard, what] of [['Can you ask Docs to look at the speaker?', 'Look at the speaker.'], ['please tell the docs one to use the blue picture', 'Use the blue picture.'], ['Could you get docs to check the links again, please?', 'Check the links again, please.']] as const) {
      expect(await told(heard), heard).toBe(`${what}\n\nWhat I said aloud to Chief: "${heard}"`)
    }
    // With more than its name before the "to", or none of it, it goes as they said it.
    for (const heard of ['ask Docs not to use the blue picture', 'ask Docs why the build is slow', 'Docs, tell the sellers to wait', 'tell Docs we are going to close the shop', 'tell Docs I want to stop']) expect(await told(heard), heard).toBe(heard)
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
    expect(devices.sends[0].text).toBe('Keep it closed\n\nThat is my answer to "Open the beta to the testers tonight?" What I said aloud to Chief: "ừ làm đi"')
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

// "Why not tonight?", after "Open it to the testers tonight?", went to the agent as their answer where the model was sure of it (2026-12-30).
describe('why not something is a question of theirs, however sure the model is of it', () => {
  const asked = (): Decision => { const { n } = reader.write(site, 'agent', 'Open the beta to the testers tonight?'); return decisions.add({ kind: 'ship', agent: site.id, message: n, question: 'Open the beta to the testers tonight?', options: ['Yes, open it', 'No, keep it closed'], facts: ['All 31 checks pass.'], spoken: 'The beta is ready and all checks pass. Open it to the testers tonight?', pick: 1, yes: 0, no: 1, why: 'Untested.' }) }
  const decide = async (words: string, option?: string): Promise<boolean> => { devices.sends.length = 0; const d = asked(), { ok } = await delivery.decide(turn(words, { table: d.id }), { decision: d.id, ...(option && { option }), words, clear: true }); decisions.close(d.id, 'moved_on'); if (devices.sends.length > 0 !== ok) throw new Error('it says otherwise than it did'); return ok }
  it.each([
    'why not tonight?', 'Why not tonight', 'So why not tonight?', 'But why not tonight?', 'Hmm, why not today?', 'I see. Why not tonight?', 'Why not to the testers?', 'Why not now?', 'why not open it tonight?', 'Why not keep it closed?', "Why don't we open it tonight?", "Why shouldn't we open it tonight?", 'Why can we not open it tonight?', 'Why not Friday?',
    'sao không làm tối nay?', 'Sao không mở tối nay?', 'sao không mở tối nay', 'Tại sao không mở tối nay?', 'Vậy sao không tối nay?', 'Sao lại không mở tối nay?', 'Sao chưa mở tối nay?', 'Sao mình không mở tối nay?',
  ])('"%s" is not sent', async (words) => { for (const option of ['Yes, open it', 'No, keep it closed', undefined]) expect(await decide(words, option), option).toBe(false) })
  it.each(['Why not, open it.', 'Why not! Open it tonight.', 'Yes, why not, open it.', 'Sure, why not.', 'Ừ, sao không, mở đi.'])('and "%s" goes', async (words) => { expect(await decide(words, 'Yes, open it')).toBe(true) })
})

it('half an option is no answer, however sure the model is of it', async () => {
  const d = decisions.add({ kind: 'ship', agent: site.id, message: reader.write(site, 'agent', 'Put it up?').n, question: 'Put it up?', options: ['Yes, put it up', 'No, leave it off'], facts: [], spoken: 'The page is ready. Put it up?', pick: 0, yes: 0, no: 1, why: 'Ready.' })
  const back: Array<number | undefined> = []
  for (const option of ['Yes, put it up', undefined]) expect(await delivery.decide(turn('Put it', { table: d.id, onUnclear: (_, option) => { back.push(option) } }), { decision: d.id, ...(option && { option }), words: 'Put it', clear: true })).toMatchObject({ ok: false })
  expect([devices.sends, back]).toEqual([[], [0, 0]])
  expect(await delivery.decide(turn('Put it up', { table: d.id }), { decision: d.id, option: 'Yes, put it up', words: 'Put it up', clear: true })).toMatchObject({ ok: true })
})
