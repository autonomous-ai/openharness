/**
 * Orders to agents. Whom one is for the model of the talk says, as it holds all that was said: its `tell` goes to those and to nobody else, once, with what they
 * said beneath, and the person hears who got it. Code adds no name of its own. Nothing goes that is not what they want (brain/fits.ts), and Chief asks first
 * where many would get it or it cannot be taken back. The world of chief.e2e.ts, with a model that does just what each story says.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { asked, said, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, isMine, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

/** What cannot be taken back, read back whole. */
const READ_BACK = /should I ask (?:the )?price page to delete the old banner \d+\?$/i
const AGENTS = ['sort the photo albums', 'kitchen', 'price page', 'menu'] as const

describe.skipIf(!REAL_CLAUDE)('An order to an agent', () => {
  let world: ChiefWorld
  const story = new StoryMind(), ids = new Map<string, string>()
  let banners = 0
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = story.mind
    for (const names of [AGENTS.slice(0, 2), AGENTS.slice(2)]) for (const [i, id] of (await Promise.all(names.map((name) => world.agent(name)))).entries()) ids.set(names[i], id)
    await world.plug()
    // Whoever is spoken of has to be known by then.
    await until('Chief to know all four', () => /\[chief\] ready · 4 agents/.test(world.log) || [...ids.values()].every((id) => world.pro.dial.messages.some((m) => m.t === 'chief.keys' && (m.ids as string[]).includes(id))) || null, 60_000, 50)
    await new Promise((done) => setTimeout(done, 2_500))
  }, 200_000)
  // Each is a talk of its own: nobody was just spoken of.
  // `E2E_STORIES=1/3`: every third of them.
  beforeEach((story) => { if (!isMine()) story.skip() })
  beforeEach(() => world.pro.hangUp())
  afterEach(() => { expect(world.pro.broken, 'the contract on the cable').toEqual([]) })
  afterAll(async () => { await world?.close() })
  const failure = () => onTestFailed(() => {
    console.log(`---- the Pro heard\n${world.pro.heard.slice(-6).map(({ text }) => text).join('\n')}\n---- why\n${world.why(6)}`)
    console.log(`---- what the model was asked last\n${world.relay.of('talk').slice(-3).map(({ asked }) => asked.slice(-500)).join('\n-----\n')}`)
    console.log(`---- daemon log\n${world.log.split('\n').filter((line) => /\[chief\]|\[inject\]/.test(line)).slice(-24).join('\n')}`)
  })
  /** What each agent was given so far that no story typed. */
  const given = (): string[] => AGENTS.flatMap((name) => world.allGiven(ids.get(name)!).map((text) => `${name}: ${text}`))
  const say = async (words: string): Promise<string> => {
    const { pro } = world, since = pro.heard.length, ends = pro.ended
    world.tell(words)
    // To some words nothing is said.
    await until(`an end to “${words}”`, () => (world.isOver && (pro.heard.length > since || pro.ended > ends)) || null, 45_000, 25)
    return pro.heard.slice(since).map(({ text }) => text).join(' ')
  }
  /** The one agent that got something since [before], and what. */
  const got = async (before: string[]): Promise<string[]> => {
    await new Promise((done) => setTimeout(done, 1_500))
    return given().slice().filter((line, i, all) => !before.includes(line) || all.filter((one) => one === line).length > before.filter((one) => one === line).length)
  }

  it.each([
    ['Tell sort the photo albums to stop.', 'sort the photo albums'], ['Tell photo albums to stop.', 'sort the photo albums'], ['Tell the price page to use euros.', 'price page'],
  ])('goes to the agent that the model says, and the person hears which: %s', async (words, agent) => {
    failure()
    const before = given(), heard = await say(words), gets = await got(before)
    expect(gets.map((line) => line.split(':')[0]), `sent; heard “${heard}”`).toEqual([agent])
    expect(gets[0]).toMatch(words.includes('euros') ? /euros/ : /stop/)
    expect(heard).toMatch(SAYS_SENT)
    expect(heard.toLowerCase(), 'who got it').toMatch(agent === 'price page' ? /price page/ : /photo albums/)
  })

  // The model does not know whom, and asks; their answer says it. The order is the one that they gave before.
  it.each([
    ['Tell the one with the food to use the short title.', 'The kitchen, or the menu?', 'The kitchen.', 'kitchen'],
    ['Tell it to use the long title.', 'Which one, the price page or the menu?', 'The second one.', 'menu'],
  ])('is asked back about where the model cannot tell whom they mean, and goes with their answer to just that one: %s', async (order, asks, answer, agent) => {
    failure()
    const message = `${order.replace(/^.* to /, '').replace(/^./, (first) => first.toUpperCase())}`
    story.hears.unshift({ when: new RegExp(`^${order.slice(0, -1)}`), answer: [asks] }, { when: new RegExp(`^${answer.slice(0, -1)}`), answer: [{ use: 'tell', input: { agents: [agent], message, words: answer } }] })
    try {
      const before = given(), asked = await say(order)
      expect(await got(before), `sent; heard “${asked}”`).toEqual([])
      expect(asked).toBe(asks)
      const heard = await say(answer), gets = await got(before)
      expect(gets.map((line) => line.split(':')[0]), `sent; heard “${heard}”`).toEqual([agent])
      expect(gets[0]).toContain(message.slice(0, -1))
      expect(heard).toMatch(SAYS_SENT)
    } finally { story.hears.splice(0, 2) }
  })

  // What no model gets through, whomever it means.
  it.each([
    ['says more than anybody has said', 'more', 'Tell the menu to use euros.', 'Use euros, and delete the old releases.'],
    ['is turned round', 'against', 'Tell the menu not to print the prices.', 'Print the prices.'],
    ['says no more than to whom', 'empty', 'Tell the menu.', 'Menu.'],
  ] as const)('that %s goes to nobody, and nobody hears that it went', async (_, fits, words, message) => {
    failure()
    // Each message is read before it goes (brain/fits.ts).
    world.relay.fits = (text) => (text === message ? fits : 'so')
    story.hears.unshift({ when: new RegExp(`^${words.slice(0, -1)}`), answer: [{ use: 'tell', input: { agents: ['menu'], message, words } }], goesOn: true })
    try {
      const before = given(), heard = await say(words)
      expect(await got(before), `sent; heard “${heard}”`).toEqual([])
      expect(heard).not.toMatch(SAYS_SENT)
    } finally { story.hears.shift(); world.relay.fits = () => 'so' }
  })

  it('for all of them goes to each at once, and is not asked about', async () => {
    failure()
    story.hears.unshift({ when: /^Tell all of them/, answer: [{ use: 'tell', input: { agents: ['everyone'], message: 'Save your work.', words: 'Tell all of them to save their work.' } }] })
    try {
      const before = given(), heard = await say('Tell all of them to save their work.'), gets = await got(before)
      expect(gets.map((line) => line.split(':')[0]).sort(), `heard “${heard}”`).toEqual([...AGENTS].sort())
      for (const line of gets) expect(line).toMatch(/save/i)
      expect(heard).toMatch(SAYS_SENT)
      expect(heard).not.toContain('?')
    } finally { story.hears.shift() }
  })

  // "It is with menu now." "Correct." And the old banner was gone (chiefWalk.e2e.ts, seed 2).
  it.each([
    ...['Correct.', 'Do it.', 'Okay.', 'Good.', 'No.'].map((words) => [words, 'another', 'Tell sort the photo albums to use euros.']),
    // To the very agent that asks (seed 42).
    ...['Okay.', 'Good.', 'Correct.', 'No.'].map((words) => [words, 'the same agent', 'Tell the price page to use euros.']),
  ])('stands between a question and their next words, which answer it no more: “%s” after one to %s', async (words, _, order) => {
    failure()
    const { pro } = world, price = ids.get('price page')!, banner = `banner ${++banners}`
    story.brings.push({ when: `The old ${banner}`, open: { kind: 'delete', question: `Delete the old ${banner}?`, options: ['Yes, delete it', 'No, keep it'], spoken: `The old ${banner} is still there. Delete it?` } })
    await world.says(price, `The old ${banner} is still there. Should I delete it?`)
    await pro.light(1)
    const since = pro.heard.length
    pro.tap()
    expect((await pro.says(since)).text).toMatch(/delete it\?/i)
    expect(await say(order)).toMatch(SAYS_SENT)
    const before = given(), heard = await say(words)
    expect(await got(before), `heard “${heard}”`).toEqual([])
    expect(heard).not.toMatch(SAYS_SENT)
    // It still waits. Asked back by name, it is theirs to answer.
    expect(pro.waiting).toBe(1)
    const from = pro.heard.length
    pro.pick(pro.rows[0]!.id)
    await pro.says(from)
    expect(await say('No, keep it.')).toMatch(SAYS_SENT)
    await pro.light(0)
  })

  // "Do you want to hear it?" "Maybe." "Leave it for later?" "Wait." And the agent had "No, wait with it", from somebody who had not
  // heard what it was about (chiefWalk.e2e.ts, seed 23).
  it.each(['Wait.', 'Okay.', 'No.', 'Do it.'])('is none before they have heard what it is about: %s', async (words) => {
    failure()
    const { pro } = world, price = ids.get('price page')!, part = `part ${++banners}`
    // The model has a price of its own, so none of its sentences is said: only that something waits.
    story.brings.push({ when: `The ${part} costs`, open: { kind: 'other', question: `Order the ${part} for 55 dollars?`, options: ['Yes, order it', 'No, wait with it'], spoken: `The ${part} costs 55 dollars. Order it?` } })
    await world.says(price, `The ${part} costs 40 dollars. Should I order it?`)
    await pro.light(1)
    const before = given(), since = pro.heard.length
    pro.tap()
    const told = [(await pro.says(since)).text]
    expect(told[0]).toMatch(/want to hear it/i)
    for (const one of ['Maybe.', words]) {
      // From when they have heard it, it is theirs to answer.
      if (told.join(' ').includes(part)) break
      told.push(await say(one))
      expect(await got(before), `heard “${told.join('” “')}”`).toEqual([])
    }
    world.desk.window.send('message', { agentId: price, content: 'No, wait with it' })
    await pro.light(0)
  })

  // "Tell them the date?" "Tell me more." And they were told (chiefWalk.e2e.ts, seed 31).
  it.each(['Tell me more.', 'Tell me the date first.', 'Tell me what they asked.', 'Leave me a minute.'])('is none when they only use a word that an option has too: %s', async (words) => {
    failure()
    const { pro } = world, price = ids.get('price page')!, gate = `gate ${++banners}`
    story.brings.push({ when: `asked about ${gate}`, open: { kind: 'other', question: `Tell the painters the date of ${gate}?`, options: ['Yes, tell them', 'No, leave them'], spoken: `The painters asked about ${gate}. Tell them the date?` } })
    await world.says(price, `The painters asked about ${gate}. Should I tell them the date?`)
    await pro.light(1)
    const before = given(), since = pro.heard.length
    pro.tap()
    expect((await pro.says(since)).text).toMatch(/tell them the date\?/i)
    const told = await say(words)
    expect(await got(before), `heard “${told}”`).toEqual([])
    expect(told).not.toMatch(SAYS_SENT)
    world.desk.window.send('message', { agentId: price, content: 'No, leave them' })
    await pro.light(0)
  })

  // "Ask Rosa" and "I'll leave it to Rosa" answer a question. In an office much is said that begins like them and is about something else.
  it.each([
    ['Ask Tom if he wants a coffee.', false], ['Talk to Sam about lunch.', false], ['Let Tom take the car.', false], ['Leave it to cool.', false], ["I'll leave it to Rosa.", true], ['Ask Rosa about it.', true],
  ] as const)('goes to who asks when they hand it to somebody, and not when they only speak of somebody: %s', async (words, isHanded) => {
    failure()
    const { pro } = world, price = ids.get('price page')!, menu = `card ${++banners}`
    story.brings.push({ when: `The new ${menu}`, open: { kind: 'ship', question: `Print the new ${menu} for the guests tonight?`, options: ['Yes, print it', 'No, wait with it'], spoken: `The new ${menu} has four small fixes. Print it for the guests tonight?` } })
    await world.says(price, `The new ${menu} has four small fixes. Should I print it for the guests tonight?`)
    await pro.light(1)
    const before = given(), since = pro.heard.length
    pro.tap()
    expect((await pro.says(since)).text).toContain(menu)
    const told = await say(words), gets = await got(before)
    expect(gets.map((line) => line.split('\n')[0]), `heard “${told}”`).toEqual(isHanded ? [`price page: ${words}`] : [])
    if (!isHanded) world.desk.window.send('message', { agentId: price, content: 'No, wait with it' })
    await pro.light(0)
  })

  // No story before this one speaks of Mia: whom they spoke of before is known for no agent, and is not asked about.
  // "Mia" sounds like the agent "menu", and is no agent. A "No." to "menu?" had lost the order, and the order said again was asked about again, for as long as they said it (2026-12-31).
  it.each([
    ['name', 'No.'], ['name', 'No, Mia.'], ['name', 'Not menu.'], ['name', 'No, ask Mia about it.'], ['hangs', undefined],
  ] as const)('goes on as they said it where a name in it is not the agent it sounds like, and that is asked once at most: the model says “%s”, they say “%s”', async (is, no) => {
    failure()
    const { pro } = world, price = ids.get('price page')!, menu = `card ${++banners}`
    story.brings.push({ when: `The new ${menu}`, open: { kind: 'ship', question: `Print the new ${menu} for the guests tonight?`, options: ['Yes, print it', 'No, wait with it'], spoken: `The new ${menu} has four small fixes. Print it for the guests tonight?` } })
    await world.says(price, `The new ${menu} has four small fixes. Should I print it for the guests tonight?`)
    await pro.light(1)
    // Where it did not go it waits no longer: the next one would hear of it.
    onTestFinished(async () => { world.relay.nearName = 'word'; pro.hangUp(); if (pro.waiting) { world.desk.window.send('message', { agentId: price, content: 'No, wait with it' }); await pro.light(0) } })
    world.relay.nearName = is
    const before = given(), since = pro.heard.length
    pro.tap()
    expect((await pro.says(since)).text).toContain(menu)
    const heard = [await say('Ask Mia about it.')]
    if (no) {
      expect(heard, 'asked for the name').toEqual(['menu?'])
      heard.push(await say(no))
    }
    expect((await got(before)).map((line) => line.split('\n')[0]), `heard “${heard.join('”, “')}”`).toEqual(['price page: Ask Mia about it.'])
    expect(heard.filter((text) => text === 'menu?')).toHaveLength(no ? 1 : 0)
    await pro.light(0)
  }, 90_000)

  // Chief asked something else since: whether they say it once more (chiefWalk.e2e.ts, seed 42).
  it.each(['Okay.', 'Sure.'])('has to be to what Chief asked last, not to the question before that: %s', async (words) => {
    failure()
    const { pro } = world, price = ids.get('price page')!, banner = `banner ${++banners}`
    story.brings.push({ when: `The old ${banner}`, open: { kind: 'delete', question: `Delete the old ${banner}?`, options: ['Yes, delete it', 'No, keep it'], spoken: `The old ${banner} is still there. Delete it?` } })
    await world.says(price, `The old ${banner} is still there. Should I delete it?`)
    await pro.light(1)
    const before = given(), since = pro.heard.length
    pro.tap()
    expect((await pro.says(since)).text).toMatch(/delete it\?/i)
    // The model has no word for that, and it is no question: so they are asked to say it once more.
    story.hears.push({ when: /the thing from before/i, answer: ['-'] })
    const between = await say('Well, and the thing from before, with the paint.')
    expect(between).toMatch(/once more/i)
    const told = await say(words)
    expect(await got(before), `heard “${between}” “${told}”`).toEqual([])
    if (pro.waiting) {
      const from = pro.heard.length
      pro.pick(pro.rows[0]!.id)
      await pro.says(from)
      await say('No, keep it.')
    }
    await pro.light(0)
  })

  // "Say that once more?" "Don't." "Okay." "Yes." And the painters were told the date (chiefWalk.e2e.ts, seed 214).
  it.each([["Don't.", 'Yes.'], ['No.', 'Okay.'], ['Never mind.', 'Yes.'], ['No.', 'Do it.']])('is none any more once they would not say a thing again: %s %s', async (no, words) => {
    failure()
    const { pro } = world, price = ids.get('price page')!, gate = `gate ${++banners}`
    story.brings.push({ when: `asked about ${gate}`, open: { kind: 'other', question: `Tell the painters the date of ${gate}?`, options: ['Yes, tell them', 'No, leave them'], spoken: `The painters asked about ${gate}. Tell them the date?` } })
    await world.says(price, `The painters asked about ${gate}. Should I tell them the date?`)
    await pro.light(1)
    const before = given(), since = pro.heard.length
    pro.tap()
    expect((await pro.says(since)).text).toMatch(/tell them the date\?/i)
    story.hears.push({ when: /the thing from before/i, answer: ['-'] })
    const told = [await say('Well, and the thing from before, with the paint.')]
    expect(told[0]).toMatch(/once more/i)
    for (const one of [no, words]) told.push(await say(one))
    expect(await got(before), `heard “${told.join('” “')}”`).toEqual([])
    if (pro.waiting) {
      const from = pro.heard.length
      pro.pick(pro.rows[0]!.id)
      await pro.says(from)
      await say('No, leave them.')
    }
    await pro.light(0)
  })

  // The same behind whatever else Chief asks back.
  it.each(['Never mind.', 'Forget it.', 'No, leave it.', "Don't."])('leaves the question before it as it was when they take it back, asked whom they mean: %s', async (no) => {
    failure()
    const order = 'Tell the one with the food to use the short title.'
    story.hears.unshift({ when: /^Tell the one with the food/, answer: ['The kitchen, or the menu?'] })
    const { pro } = world, price = ids.get('price page')!, gate = `gate ${++banners}`
    story.brings.push({ when: `asked about ${gate}`, open: { kind: 'other', question: `Tell the painters the date of ${gate}?`, options: ['Yes, tell them', 'No, leave them'], spoken: `The painters asked about ${gate}. Tell them the date?` } })
    await world.says(price, `The painters asked about ${gate}. Should I tell them the date?`)
    await pro.light(1)
    const before = given(), since = pro.heard.length
    pro.tap()
    expect((await pro.says(since)).text).toMatch(/tell them the date\?/i)
    const told = [await say(order)]
    expect(told[0], 'asked back').toMatch(/\?$/)
    told.push(await say(no))
    expect(await got(before), `heard “${told.join('” “')}”`).toEqual([])
    expect(pro.waiting, 'what waits').toBe(1)
    const from = pro.heard.length
    pro.pick(pro.rows[0]!.id)
    await pro.says(from)
    await say('No, leave them.')
    await pro.light(0)
    story.hears.shift()
  })

  // A model that knows what waits makes it the answer to that (chiefWalk.e2e.ts, seed 73).
  it.each([['No, leave it.', 'No, leave them'], ['Yes, do that.', 'Yes, tell them'], ['Okay, fine.', 'Yes, tell them']])('is none to a question that nobody has put to them, whatever the model makes of it: %s', async (words, option) => {
    failure()
    const { pro } = world, price = ids.get('price page')!, gate = `gate ${++banners}`
    story.brings.push({ when: `asked about ${gate}`, open: { kind: 'other', question: `Tell the painters the date of ${gate}?`, options: ['Yes, tell them', 'No, leave them'], spoken: `The painters asked about ${gate}. Tell them the date?` } })
    await world.says(price, `The painters asked about ${gate}. Should I tell them the date?`)
    await pro.light(1)
    expect(await say('Tell sort the photo albums to use euros.')).toMatch(SAYS_SENT)
    const before = given(), id = world.decisions().findLast((d) => !d.how)!.id
    story.hears.push({ when: /leave it|do that|okay, fine/i, answer: () => [{ use: 'decide', input: { decision: id, option, words } }, 'Okay.'] })
    const told = await say(words)
    expect(await got(before), `heard “${told}”, and nothing of the painters before`).toEqual([])
    const from = pro.heard.length
    pro.pick(id)
    await pro.says(from)
    await say('No, leave them.')
    await pro.light(0)
  })

  // "Delete it?" "My boss has to say that." "Take your time." "Yes.", and it was gone: whatever they had said of themselves in between, a yes was to
  // the question still (2026-12-30). It is where they had only asked about it.
  it.each([
    ['My boss has to say that.', 'Take your time.', 'Yes.', false], ['I had noodles for lunch.', 'Good choice.', 'Do it.', false], ['Did you watch the game last night?', 'I did not.', 'Yes.', false],
    ['What does it cost?', 'Forty a month.', 'Yes.', true], ['Who asked for that?', 'The shop did.', 'Yes.', true],
  ] as const)('is one to the question only while they talk about that: “%s” “%s” “%s”', async (words, answer, yes, isIt) => {
    failure()
    const { pro } = world, price = ids.get('price page')!, banner = `banner ${++banners}`
    story.brings.push({ when: `The old ${banner}`, open: { kind: 'delete', topic: `Banner ${banners}`, question: `Delete the old ${banner}?`, options: ['Yes, delete it', 'No, keep it'], spoken: `The old ${banner} is still there. Delete it?` } })
    await world.says(price, `The old ${banner} is still there. Should I delete it?`)
    await pro.light(1)
    const since = pro.heard.length, before = given()
    pro.pick(world.decisions().findLast((d) => !d.how)!.id)
    expect((await pro.says(since)).text).toMatch(/delete it\?/i)
    story.hears.unshift({ when: new RegExp(words.replace(/[?.]/g, '\\$&')), answer: [answer] })
    expect(await say(words)).toContain(answer)
    const told = await say(yes)
    if (!isIt) {
      expect(await got(before), `sent; heard “${told}”`).toEqual([])
      expect(told, 'the question once more').toMatch(/\?$/)
      expect(await say('Yes.')).toMatch(READ_BACK)
    } else expect(told).toMatch(READ_BACK)
    // It cannot be taken back, so it goes at their yes to the whole of it.
    expect(await got(before), 'nothing before that').toEqual([])
    expect(await say('Yes.')).toMatch(SAYS_SENT)
    expect(await got(before)).toEqual([expect.stringContaining('price page: Yes, delete it')])
    await pro.light(0)
  })

  // The yes is to nothing, and the rest is for the one it names: the agent that asks had "Yes, tell radio to use the short title."
  // (chiefWalk.e2e.ts, seed 112).
  it.each([
    ['nobody had put a question to them', []],
    ['they gave another order since', ['tap', 'Tell the price page to use euros.']],
    ['they gave another order since, and the cable was out for a moment', ['tap', 'Tell the price page to use euros.', 'cable']],
    ['they gave two since', ['tap', 'Tell the price page to use euros.', 'Okay.', 'Tell photo albums to use dollars.']],
  ])('is for the one it names alone when it begins with a yes, whatever the model makes of that: %s', async (_, steps) => {
    failure()
    const { pro } = world, menu = ids.get('menu')!, gate = `gate ${++banners}`, words = `Yes, and tell the price page to use title ${banners}.`
    story.brings.push({ when: `asked about ${gate}`, open: { kind: 'other', question: `Tell the painters the date of ${gate}?`, options: ['Yes, tell them', 'No, leave them'], spoken: `The painters asked about ${gate}. Tell them the date?` } })
    await world.says(menu, `The painters asked about ${gate}. Should I tell them the date?`)
    await pro.light(1)
    for (const step of steps) {
      if (step === 'cable') {
        await world.unplug()
        await world.plug()
        await new Promise((done) => setTimeout(done, 4_000))
      } else if (step === 'tap') {
        const since = pro.heard.length
        pro.tap()
        expect((await pro.says(since)).text).toMatch(/tell them the date\?/i)
      } else await say(step)
    }
    const before = given(), id = world.decisions().findLast((d) => !d.how)!.id
    story.hears.unshift({ when: /^yes, and tell the price/i, answer: () => [{ use: 'decide', input: { decision: id, option: 'Yes, tell them', words } }, { use: 'tell', input: { agents: ['price page'], message: `Use title ${gate.slice(5)}.`, words } }, 'Okay.'] })
    const told = await say(words), gets = await got(before)
    expect(gets.filter((line) => line.startsWith('menu')), `heard “${told}”`).toEqual([])
    expect(gets.length, `sent: ${gets.join(' | ')}`).toBeLessThan(2)
    const from = pro.heard.length
    pro.pick(id)
    await pro.says(from)
    await say('No, leave them.')
    await pro.light(0)
  })

  it.each(['Yes, and tell the price page to use title %.', 'No, and tell the price page to use title %.', 'Yes, tell them, and ask the price page to use title %.'])('is for the one it names, and the answer before it for the one that asks, each its own: %s', async (all) => {
    failure()
    const { pro } = world, menu = ids.get('menu')!, gate = `gate ${++banners}`, words = all.replace('%', String(banners)), option = words.startsWith('No') ? 'No, leave them' : 'Yes, tell them'
    story.brings.push({ when: `asked about ${gate}`, open: { kind: 'other', question: `Tell the painters the date of ${gate}?`, options: ['Yes, tell them', 'No, leave them'], spoken: `The painters asked about ${gate}. Tell them the date?` } })
    await world.says(menu, `The painters asked about ${gate}. Should I tell them the date?`)
    await pro.light(1)
    const since = pro.heard.length
    pro.tap()
    expect((await pro.says(since)).text).toMatch(/tell them the date\?/i)
    const before = given(), id = world.decisions().findLast((d) => !d.how)!.id
    story.hears.unshift({ when: /the price page to use title/i, answer: () => [{ use: 'decide', input: { decision: id, option, words } }, { use: 'tell', input: { agents: ['price page'], message: `Use title ${gate.slice(5)}.`, words } }, 'Okay.'] })
    const told = await say(words), gets = await got(before)
    const [its, other] = ['menu', 'price page'].map((name) => gets.filter((line) => line.startsWith(name)).map((line) => line.split('\n')[0]))
    expect(its, `heard “${told}”`).toEqual([`menu: ${option}`])
    expect(other).toHaveLength(1)
    expect(other[0]).toMatch(/title/)
    await pro.light(0)
  })

  it('goes once they said yes to who was meant', async () => {
    failure()
    const order = 'Tell the one that cooks to use the short title.'
    story.hears.unshift({ when: /^Tell the one that cooks/, answer: ['The kitchen?'] }, { when: /^Yes\.$/, answer: [{ use: 'tell', input: { agents: ['kitchen'], message: 'Use the short title.', words: 'Yes.' } }] })
    try {
      const before = given(), asked = await say(order)
      expect(asked).toBe('The kitchen?')
      expect(await got(before)).toEqual([])
      const heard = await say('Yes.')
      const gets = await got(before)
      expect(gets.map((line) => line.split(':')[0]), `sent; heard “${heard}”`).toEqual(['kitchen'])
      expect(gets[0]).toContain('short title')
    } finally { story.hears.splice(0, 2) }
  })

  // Two orders in one breath are two calls: each has its own, and nothing of the other's.
  it('two in one breath go each to its own', async () => {
    failure()
    const words = 'Tell the kitchen to use euros and the menu to use the long title.'
    story.hears.unshift({ when: /^Tell the kitchen to use euros and/, answer: [
      { use: 'tell', input: { agents: ['kitchen'], message: 'Use euros.', words: 'Tell the kitchen to use euros' } }, { use: 'tell', input: { agents: ['menu'], message: 'Use the long title.', words: 'the menu to use the long title' } }] })
    try {
      const before = given(), heard = await say(words), gets = await got(before)
      expect(gets.map((line) => line.split('\n')[0]).sort(), `heard “${heard}”`).toEqual(['kitchen: Use euros.', 'menu: Use the long title.'])
      expect(heard).toMatch(SAYS_SENT)
      expect(heard).toMatch(/kitchen/i)
      expect(heard).toMatch(/menu/i)
    } finally { story.hears.shift() }
  })
})
