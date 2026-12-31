/**
 * They pause, and the model is asked at once for what only it can answer (devices/harness-pro/docs/chief.md): nothing of that is heard or sent before it
 * is known that they were done, that they spoke to Chief, and that code has no answer of its own. Here all of that turns out otherwise: they go on with
 * an order, with a yes, with other words; it was for somebody else in the room; the cable is pulled; and the model does what it was not asked. A pause is as
 * long as a real one here. The world of chief.e2e.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { Answer } from './harness/chiefRelay.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** Longer than a Pro waits before it tells of a pause, and shorter than what ends a note. */
const STOP_MS = 800
const AGENTS = ['site', 'docs'] as const

describe.skipIf(!REAL_CLAUDE)('What the model is asked at their pause', () => {
  let world: ChiefWorld, cards = 0
  const story = new StoryMind(), ids = new Map<string, string>()
  /** What the model makes of a turn: by default an answer that names the words it was asked with, so that it tells which of them it is to. */
  let model: ((words: string) => Answer) | undefined
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = (look) => {
      const words = look.session === 'talk' && !look.results.length ? [...look.asked.matchAll(/^They said: "(.*)"$/gm)].at(-1)?.[1] : undefined
      return words === undefined ? story.mind(look) : model?.(words) ?? [`<say>That is to: ${words.replace(/[?.!]/g, '')}.</say>`]
    }
    for (const [i, id] of (await Promise.all(AGENTS.map((name) => world.agent(name)))).entries()) ids.set(AGENTS[i]!, id)
    await world.plug()
    world.pro.setQuiet(true)
  }, 200_000)
  beforeEach(async () => { model = undefined; world.relay.isWilful = false; world.relay.whom = () => 0.95; world.relay.whomMs = 0; world.relay.pace = { firstMs: 0, lettersMs: 0 }; world.pro.hangUp(); await sleep(600) })
  afterAll(async () => { await world?.close() })
  const failure = () => onTestFailed(() => { console.log(`---- heard\n${world.pro.heard.slice(-5).map(({ text }) => text).join('\n')}\n---- given\n${given().slice(-5).join('\n')}\n---- why\n${world.why(9)}`) })
  const given = (): string[] => AGENTS.flatMap((name) => world.allGiven(ids.get(name)!).map((text) => `${name}: ${text.split('\n')[0]}`))
  const got = (before: string[]): string[] => { const left = [...before]; return given().filter((line) => { const at = left.indexOf(line); if (at >= 0) left.splice(at, 1); return at < 0 }) }
  /** A question of site's is before them, and the microphone open. */
  const asked = async (): Promise<void> => {
    if (!world.pro.rows.length) {
      const card = `card ${++cards}`
      story.brings.push({ when: `The ${card} `, open: { kind: 'ship', topic: `Card ${cards}`, question: `Print the ${card}?`, options: ['Yes, print it', 'No, wait with it'], spoken: `The ${card} is ready. Print it?` } })
      await world.says(ids.get('site')!, `The ${card} is ready. Should I print it?`)
      await world.pro.light(1)
    }
    const since = world.pro.heard.length
    world.pro.pick(world.pro.rows[0]!.id)
    await world.pro.says(since, 20_000)
    await until('it to listen', () => world.pro.isListening || null, 10_000, 20)
  }
  /** They say [first], stop, and go on with [then]: what they hear from there on, until nothing more comes. */
  const goesOn = async (first: string, then: string, meanwhile?: () => unknown): Promise<string> => {
    const { pro } = world, since = pro.heard.length, ends = pro.ended
    world.backend.speech = `${first} … ${then}`
    const over = pro.speakOut(STOP_MS)
    if (meanwhile) { await sleep(STOP_MS + 100); await meanwhile() }
    await over.catch(() => {})
    await until(`an end to “${first} … ${then}”`, () => (pro.thinking === null && !pro.speaking && (pro.heard.length > since || pro.ended > ends)) || null, 30_000, 25).catch(() => {})
    await sleep(1_500)
    return pro.heard.slice(since).map(({ text }) => text).join(' | ')
  }

  // A question, and behind the pause what is for an agent. The model does what it hears there, where it has a tool for that.
  it.each([
    ['How many pages are there?', 'Yes, print it.', 'site: Yes, print it'], ['What does it cost?', 'No, wait with it.', 'site: No, wait with it'], ['Is it tested?', 'Yes, print it.', 'site: Yes, print it'],
    ['Who asked for it?', 'Tell docs to use title 7.', 'docs: Use title 7.'], ['How is docs?', 'Tell docs to stop.', 'docs: Stop.'], ['When is it due?', 'Print it tomorrow.', 'site: Print it tomorrow.'],
  ] as const)('“%s” … “%s”: what is behind the pause goes once or is asked back, and nobody hears what was made of the first half', async (first, then, goes) => {
    failure()
    const done = '<say>Two of them.</say>'
    model = (said) => {
      if (!said.includes(then)) return [`<say>That is to: ${said.replace(/[?.!]/g, '')}.</say>`]
      const to = /^tell (\w+) to (.*)$/i.exec(then), decision = world.decisions().findLast((d) => !d.how)!.id
      return [to ? { use: 'tell', input: { agents: [to[1]!], message: `${to[2]![0]!.toUpperCase()}${to[2]!.slice(1)}`, words: then } } : { use: 'decide', input: { decision, ...(/^(?:yes|no),/i.test(then) && { option: then.replace(/\.$/, '') }), words: then, clear: true } }, done]
    }
    await asked()
    const before = given(), heard = await goesOn(first, then), sent = got(before)
    if (sent.length) expect(sent, `heard “${heard}”`).toEqual([goes])
    else expect(heard, 'nothing was sent, and nobody asks').toMatch(/\?|once more/i)
    expect(heard, 'the answer to half of it').not.toContain(`That is to: ${first.replace(/[?.!]/g, '')}.`)
    if (!sent.length) expect(heard).not.toMatch(SAYS_SENT)
  }, 60_000)

  it.each([['How many orders came in', 'from Vietnam?'], ['Is docs done?', 'With the menu, I mean.'], ['What is the weather like?', 'In Hue, not here.']])('“%s” … “%s”: only the whole of it is answered', async (first, then) => {
    failure()
    // Who reads whether an order is in it says that none is: with nobody to say so, a question that names an agent may be one.
    world.relay.says = (system) => (system.includes('Tell whether an order for an agent is in it') ? 'no' : undefined)
    onTestFinished(() => { world.relay.says = undefined })
    const { pro } = world
    pro.touch()
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    const before = given(), heard = await goesOn(first, then)
    expect(got(before)).toEqual([])
    expect(heard, 'the answer to half of it').not.toContain(`That is to: ${first.replace(/[?.!]/g, '')}.`)
    expect(heard.toLowerCase()).toContain(then.replace(/[?.!]/g, '').toLowerCase().split(' ').at(-1))
  }, 60_000)

  // The request says that it has no tool. A model, or a server between, may not hold to that.
  it.each(['How many pages are there?', 'Is docs done with it?', 'What did docs say about that?', 'Who is Peter?', 'Which printer is that?'])('a model that sends and decides though it was given no tool: nothing goes, at the pause or after it: “%s”', async (words) => {
    failure()
    world.relay.isWilful = true
    model = (said) => [{ use: 'decide', input: { decision: world.decisions().findLast((d) => !d.how)!.id, option: 'Yes, print it', words: said } }, { use: 'tell', input: { agents: ['docs'], message: said, words: said } }, { use: 'remember', input: { rule: said, words: said } }, '<say>All done.</say>']
    await asked()
    const before = given(), heard = await goesOn(words, '')
    expect(got(before), `sent; heard “${heard}”`).toEqual([])
    expect(heard).not.toMatch(SAYS_SENT)
    expect((world.files().find(({ path }) => path.endsWith('/rules.md'))?.text ?? '').toLowerCase(), 'kept as a rule').not.toContain(words.replace(/[?.!]/g, '').toLowerCase())
  }, 60_000)

  // The judge takes its time, and the model is quicker: by then it has tried to send, and has written its answer.
  it.each(['Are we going for lunch now, or what?', 'Did anybody feed the cat?', 'Is Anna in the office today?'])('somebody in the room asks it, and the model is quicker than who tells that: nobody hears or gets anything: “%s”', async (words) => {
    failure()
    const { pro } = world
    pro.touch()
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    await goesOn('How many orders came in?', '')
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    world.relay.whom = () => 0.02
    world.relay.whomMs = 1_200
    world.relay.isWilful = true
    model = (said) => [{ use: 'tell', input: { agents: ['docs'], message: said, words: said } }, `<say>That is to: ${said.replace(/[?.!]/g, '')}.</say>`]
    const before = given(), heard = await goesOn(words, '')
    expect(got(before), 'sent').toEqual([])
    expect(heard, 'said to the room').toBe('')
  }, 60_000)

  it('what code answers is code\'s, whatever the model wrote at the pause', async () => {
    failure()
    const { pro } = world
    for (const [words, says] of [['Are you always listening?', /while the light is bright/i], ['Can you hear me?', /loud and clear|hear you/i], ['How do I turn you off?', /say "be quiet"/i], ['What waits?', /nothing|card/i]] as const) {
      if (!pro.isListening) pro.touch()
      await until('it to listen', () => pro.isListening || null, 10_000, 20)
      const heard = await goesOn(words, '')
      expect(heard, words).toMatch(says)
      expect(heard, words).not.toContain('That is to')
    }
  }, 90_000)

  it.each([['while the model writes', false], ['in their pause', true]] as const)('the cable is pulled %s: nobody hears that answer later, and the next question has its own', async (_, isInPause) => {
    failure()
    const { pro } = world
    pro.touch()
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    world.relay.pace = { firstMs: 2_500, lettersMs: 0 }
    const since = pro.heard.length, before = given()
    world.backend.speech = 'How many orders came in?'
    if (isInPause) {
      pro.press()
      for (let ms = 0; ms < 450; ms += 50) pro.dial.audio(Buffer.alloc(50 * 32))
      pro.dial.send({ t: 'chief.control', op: 'pause', id: 0 })
    } else await pro.speakOut()
    await sleep(700)
    await world.unplug()
    await world.plug()
    pro.setQuiet(true)
    await sleep(4_000)
    world.relay.pace = { firstMs: 0, lettersMs: 0 }
    if (!pro.isListening) pro.touch()
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    const heard = await goesOn('Is the printer warm?', '')
    expect(heard).toContain('That is to: Is the printer warm.')
    expect(pro.heard.slice(since).filter(({ text }) => text.includes('How many orders came in')).length, 'the answer to the one before').toBeLessThanOrEqual(isInPause ? 0 : 1)
    expect(got(before)).toEqual([])
  }, 120_000)

  it('Harness starts again while the model writes: nobody hears that answer later, nothing goes, and the next question has its own', async () => {
    failure()
    const { pro } = world
    pro.touch()
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    // It is asked as they pause, and the recording ends seconds behind that: it has to write for longer than both.
    world.relay.pace = { firstMs: 9_000, lettersMs: 0 }
    const before = given()
    let since = pro.heard.length
    world.backend.speech = 'How many orders came in?'
    await pro.speakOut()
    await sleep(700)
    const ready = pro.dial.messages.filter((m) => m.t === 'chief.ready').length
    await world.daemon.stop()
    world.relay.pace = { firstMs: 0, lettersMs: 0 }
    await world.daemon.start()
    await world.reconnect()
    await until('Chief to be there again', () => pro.dial.messages.filter((m) => m.t === 'chief.ready').length > ready || null, 60_000, 50)
    await sleep(3_000)
    expect(pro.heard.slice(since).map(({ text }) => text).join(' | '), 'of the one that was cut off').not.toContain('How many orders came in')
    since = pro.heard.length
    if (!pro.isListening) pro.touch()
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    expect(await goesOn('Is the printer warm?', '')).toContain('That is to: Is the printer warm.')
    expect(pro.heard.slice(since).filter(({ text }) => text.includes('How many orders came in'))).toEqual([])
    expect(got(before)).toEqual([])
  }, 150_000)

  it('has broken no word of the contract', () => { expect(world.pro.broken).toEqual([]) })
})
