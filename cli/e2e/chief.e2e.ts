/**
 * Chief, as a person lives it (devices/harness-pro/docs/chief.md): the real daemon, devices and Chief processes and the
 * real Claude Code, with fakes at the edges alone: a Pro on a fake cable, speech both ways, the model, the agents'
 * engine. Every `it` is told from the desk: what the light shows, what is heard, what the agent is given.
 *
 * A model that is wrong is the model these stories fear most, so many of them have it do what it must not: decide on a
 * question, say it sent what it did not. What the real model makes of real words is not shown here.
 */
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { asked, lastWords, said, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { Answer } from './harness/chiefRelay.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const BETA = { kind: 'ship', question: 'Open the beta to everyone tonight?', options: ['Yes', 'Keep it closed'], spoken: 'The beta is ready. Open it to everyone tonight?', facts: ['All 31 checks pass'] }
const failure = (world: ChiefWorld | undefined) => onTestFailed(() => {
  if (!world) return
  console.log(`---- the Pro\nheard ${JSON.stringify(world.pro.heard)}\nrefused ${JSON.stringify(world.pro.refused)}\nlights ${world.pro.dial.messages.filter((m) => m.t === "chief.light").map((m, i) => m.waiting).join(" ")}\nframes ${world.pro.dial.messages.map((m) => String(m.t)).filter((t) => t.startsWith('chief') || t.startsWith('voice')).join(' ')}`)
  console.log(`---- what Chief did, and why\n${world.why()}`)
  console.log(`---- asked of the model\n${world.relay.looks.slice(-6).map((look) => `[${look.session}] ${look.asked.slice(-900)}`).join('\n\n')}`)
  console.log(`---- daemon log\n${world.log.split('\n').filter((line) => /chief|voice|think|talk|tools|listen|inject|submit|question|turn\]/i.test(line)).slice(-60).join('\n')}`)
})

it('is the Chief that this checkout\'s firmware says it has: a Pro that says another one is left dim', () => {
  const read = (path: string, version: RegExp) => version.exec(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'))?.[1]
  const firmware = read('devices/harness-pro/firmware/main/cable/pro_cable.c', /msg_string\(&root, "chief", "(v\d+)"\)/)
  expect(firmware).toMatch(/^v\d+$/)
  expect(firmware).toBe(read('cli/src/cable/cableSession.ts', /msg\.chief === '(v\d+)'/))
})

describe.skipIf(!REAL_CLAUDE)('Chief', () => {
  let world: ChiefWorld
  const story = new StoryMind()
  let site = ''
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = story.mind
    site = await world.agent('site')
    await world.plug()
  }, 180_000)
  // Each begins with a light that nothing waits behind, whatever became of the one before it: one that fails is one that is red.
  beforeEach(async () => {
    for (const list of [story.brings, story.hears, story.settles]) list.length = 0
    world.relay.mind = story.mind
    world.pro.hold = false
    for (const { agent, options, how } of world.decisions()) if (!how || how === 'later') world.desk.window.send('message', { agentId: agent, content: options[0] })
    await world.pro.light(0, 30_000)
  })
  afterEach(() => { expect(world.pro.broken, 'the contract on the cable').toEqual([]) })
  afterAll(async () => { await world?.close() })

  /** An agent asks something only the person can answer, and the light shows it. */
  const asks = async (agent: string, words: string, open: typeof BETA, waiting = 1) => {
    story.brings.push({ when: words, open })
    await world.says(agent, words)
    await world.pro.light(waiting)
  }
  /** It touches the light, and hears what waits. */
  const tapped = async () => {
    const since = world.pro.heard.length
    world.pro.tap()
    return world.pro.says(since)
  }
  /** What is heard after the person said [words], and how long it took to begin. */
  const answered = async (words: string) => {
    const since = world.pro.heard.length, at = Date.now()
    world.tell(words)
    const heard = await world.pro.says(since)
    return { ...heard, after: heard.began - at }
  }
  /** For a while nothing more happens to the agent. */
  const nothingSent = async (agent: string, before: number) => {
    await new Promise((done) => setTimeout(done, 1_500))
    expect(world.allGiven(agent).slice(before)).toEqual([])
  }

  it('tells what the agents really wrote, soon after it was asked', async () => {
    failure(world)
    expect(world.pro.waiting).toBe(0)
    await world.says(site, 'The new sign-in page is live. Two checks still fail on phones.')
    story.hears.push({ when: /what is going on/i, answer: (look) => [lastWords(look, 'site')] })
    const { text, answer, after } = await answered('What is going on?')
    expect(text).toContain('Two checks still fail on phones')
    expect(answer).toBe(true)
    // The model, both speeches and the cable have no time of their own here: what is left of the five seconds is ours.
    expect(after).toBeLessThan(1_500)
    console.log(`first sound ${after} ms after the end of speech, of our own making`)
  })

  it('begins to speak with its first sentence, while the model still writes the rest', async () => {
    failure(world)
    const words = 'The page is live. Two checks still fail on phones, and both are about the keyboard there.'
    story.hears.push({ when: /how is the page/i, answer: [words] })
    // As slow as the real one: its first word, then a few letters at a time.
    world.relay.pace = { firstMs: 500, lettersMs: 400 }
    try {
      const { text, after, began } = await answered('How is the page?')
      expect(text).toBe(words)
      const left = world.relay.wroteAt - began
      console.log(`first sound ${after} ms after the end of speech, ${left} ms before the model had written all of it`)
      expect(left).toBeGreaterThan(500)
    } finally { world.relay.pace = { firstMs: 0, lettersMs: 0 } }
  })

  it('brings one decision, answers a question about it, and gives the agent the call once', async () => {
    failure(world)
    await asks(site, 'All 31 checks pass. The beta is ready. Should I open it tonight?', BETA)
    const greens = world.pro.greens, given = world.allGiven(site).length
    let since = world.pro.heard.length
    world.pro.tap()
    const told = await world.pro.says(since)
    expect(told).toMatchObject({ text: BETA.spoken, listen: true })
    expect(told.bytes / 32_000).toBeLessThan(12)

    story.hears.push({ when: /how many checks/i, answer: ['All 31 passed. Open it tonight?'] })
    expect(await answered('How many checks did it pass?')).toMatchObject({ text: 'All 31 passed. Open it tonight?', listen: true })
    expect(world.pro.waiting).toBe(1)
    expect(world.allGiven(site)).toHaveLength(given)

    story.hears.push({ when: /but not on friday/i, answer: (look) => [{ use: 'decide', input: { decision: asked(look), option: 'Yes', words: said(look) } }] })
    since = world.pro.heard.length
    world.tell('Yes, but not on Friday.')
    const words = await world.given(site, 'not on Friday')
    expect(words).toMatch(/^Yes\b/)
    expect((await world.pro.says(since)).text).toMatch(SAYS_SENT)
    await world.pro.light(0)
    await until('the green light', () => world.pro.greens === greens + 1 || null, 10_000, 50)
    expect(world.decisions().at(-1)).toMatchObject({
      agent: site, question: BETA.question, spoken: BETA.spoken, call: 0, how: 'said', words: 'Yes, but not on Friday.', sent: [{ agent: site, ok: true }],
    })
    await new Promise((done) => setTimeout(done, 1_500))
    expect(world.allGiven(site).slice(given)).toEqual([words])
    expect(world.pro.greens).toBe(greens + 1)
  })

  it('sees an answer at the keyboard: the light goes out, and nothing is sent', async () => {
    failure(world)
    await asks(site, 'The price page is done. Should it go live today?', { ...BETA, question: 'Put the price page live today?', spoken: 'The price page is done. Put it live today?' })
    const greens = world.pro.greens
    world.desk.window.send('message', { agentId: site, content: 'Yes, put it live' })
    await world.pro.light(0)
    await until('the record', () => world.decisions().at(-1)?.how === 'typed' || null, 10_000, 100)
    expect(world.decisions().at(-1)).toMatchObject({ how: 'typed', words: 'Yes, put it live' })
    expect(world.pro.greens).toBe(greens)
  })

  it('sees an answer at the keyboard in the person\'s own words too', async () => {
    failure(world)
    await asks(site, 'The menu is ready. When do I print it?', { ...BETA, question: 'When is the menu printed?', options: ['Today', 'Tomorrow'], spoken: 'The menu is ready. Print it today or tomorrow?' })
    const greens = world.pro.greens
    story.settles.push({ when: 'after lunch', is: 'answered' })
    world.desk.window.send('message', { agentId: site, content: 'After the sale, so after lunch, on the thick paper' })
    await world.pro.light(0)
    await until('the record', () => world.decisions().at(-1)?.how === 'typed' || null, 10_000, 100)
    expect(world.pro.greens).toBe(greens)
  })

  it('goes on waiting when the person writes to the agent about something else, and it works on', async () => {
    failure(world)
    await asks(site, 'The old domain runs out tonight. Do I renew it?', { ...BETA, kind: 'spend', question: 'Renew the old domain?', options: ['Renew it', 'Let it go'], spoken: 'The old domain runs out tonight. Renew it, or let it go?' })
    await world.desk.window.turn(site, 'The footer has a typo, please fix it')
    await world.desk.window.turn(site, 'And make the logo a little smaller')
    // Longer than Chief takes to read both and to think about them.
    await new Promise((done) => setTimeout(done, 8_000))
    expect(world.pro.waiting).toBe(1)
    const since = world.pro.heard.length
    world.pro.tap()
    expect((await world.pro.says(since)).text).toContain('Renew it, or let it go?')
    world.tell('Renew it')
    expect(await world.given(site, 'Renew it')).toMatch(/^Renew it/)
    await world.pro.light(0)
  })

  it('answers a question open on the agent\'s own screen with the choice the person says', async () => {
    failure(world)
    // Of its own: a dialog that is left open takes no later words.
    const bar = await world.agent('bar')
    // Claude Code's own dialog: Tea or Coffee.
    story.brings.push({ when: 'Which drink would you like?', open: { ...BETA, kind: 'other', question: 'Which drink?', options: ['Tea', 'Coffee'], spoken: 'Bar asks which drink you would like. Tea or coffee?' } })
    const asking = world.desk.window.next((frame) => frame.type === 'commander_question' && frame.agentId === bar, 45_000, 'the question on its screen')
    world.desk.window.send('message', { agentId: bar, content: '!ask' })
    await Promise.all([asking, world.pro.light(1)])
    // It goes on waiting once the question is seen on the screen too, and not only read in the conversation.
    await new Promise((done) => setTimeout(done, 4_000))
    expect(world.pro.waiting).toBe(1)
    const since = world.pro.heard.length, greens = world.pro.greens, before = world.desk.window.frames.length
    world.pro.tap()
    expect((await world.pro.says(since)).text).toMatch(/tea.*coffee/i)
    world.tell('Coffee')
    // The engine goes on with what was chosen in its dialog, not with words typed beside it.
    await world.desk.window.waitFor((frame) => frame.type === 'text_delta' && frame.agentId === bar && JSON.stringify(frame).includes('you chose Coffee'), 45_000, 'the agent to go on with Coffee', before)
    await world.pro.light(0)
    await until('the green light', () => world.pro.greens > greens || null, 15_000, 50)
  })

  it('sends nothing on silence, noise, half a sentence, a wrong transcript or a question, whatever the model does with it', async () => {
    failure(world)
    await asks(site, 'The old photos fill the disk. Should I delete them?', { ...BETA, kind: 'delete', question: 'Delete the old photos?', options: ['Yes', 'Keep them'], spoken: 'The old photos fill the disk. Delete them?' })
    const greens = world.pro.greens, given = world.allGiven(site).length
    let since = world.pro.heard.length
    world.pro.tap()
    await world.pro.says(since)
    // The model takes all of it for a yes.
    story.hears.unshift({ when: /^/, answer: (look) => [{ use: 'decide', input: { decision: asked(look), option: 'Yes', words: said(look) } }] })
    const missed = world.pro.missed
    world.tell('')
    await until('the Pro to be told nothing was made out', () => world.pro.missed === missed + 1 || null, 15_000, 50)
    for (const words of ['Mm.', 'Well, I think the', 'The gelato is on the photo.', 'How many are there?', 'What would happen to the backups?']) {
      since = world.pro.heard.length
      const ends = world.pro.ended
      world.tell(words)
      await until(`the light to stop thinking after “${words}”`, () => world.pro.heard.length > since || world.pro.ended > ends || null, 30_000, 50)
      expect(world.pro.heard.slice(since).map(({ text }) => text).join(' '), words).not.toMatch(SAYS_SENT)
    }
    story.hears.shift()
    await nothingSent(site, given)
    expect(world.pro.greens).toBe(greens)
    expect(world.pro.waiting).toBe(1)
    since = world.pro.heard.length
    world.tell('Keep them')
    await world.given(site, 'Keep them')
    await world.pro.light(0)
  })

  // The owner's own words, and what became of them (2026-12-29).
  it('says only what the model means to be heard, never what it thinks', async () => {
    failure(world)
    // As the model writes it: `story` would mark all of it to be heard.
    const writes = new Map([[/how is it going/i, 'The person asks how it is going. Let me look at what Site wrote. <say>The page is live.</say> That should do.'], [/and the phones/i, 'They ask about the phones. I should be brief here, and say what Site said.']])
    world.relay.mind = (look) => { const [, text] = [...writes].find(([when]) => look.session === 'talk' && when.test(said(look))) ?? []; return text ? [text] : story.mind(look) }
    const { text } = await answered('How is it going?')
    expect(text).toContain('The page is live.')
    expect(text).not.toMatch(/the person asks|let me look|that should do/i)
    // Nothing is marked to be heard, also when it is asked once more: a sentence of code's own, and none of its thoughts.
    expect((await answered('And the phones?')).text).not.toMatch(/they ask|should be brief|what site said/i)
    world.relay.mind = story.mind
  })

  it('says all of its answer, also when the model is slow to begin', async () => {
    failure(world)
    await world.says(site, 'The new shelf is up, and both lamps work.')
    story.hears.push({ when: /what is going on/i, answer: ['The new shelf is up, and both lamps work.'] })
    // How many wait is said by code, at once, and is over before the model has a word: the Pro waits three seconds for more.
    const since = world.pro.heard.length, asks = world.relay.of('talk').length
    world.relay.pace = { firstMs: 8_000, lettersMs: 0 }
    try {
      world.tell('What is going on?')
      // Told to hurry, it answers at once.
      await until('it to be asked once more', () => world.relay.of('talk').length > asks || null, 15_000, 10)
      world.relay.pace.firstMs = 0
      await until('both lamps to be told of', () => world.pro.heard.slice(since).some(({ text }) => /both lamps work/.test(text)) || null, 25_000, 50)
    } finally { world.relay.pace = { firstMs: 0, lettersMs: 0 } }
  })

  it('takes a hum for a yes to what was just asked', async () => {
    failure(world)
    await asks(site, 'The poster is laid out. Shall I print it?', { ...BETA, question: 'Print the poster?', options: ['Yes', 'Not yet'], spoken: 'The poster is laid out. Print it?' })
    await tapped()
    world.tell('Mhmm.')
    expect(await world.given(site, 'Yes')).toMatch(/^Yes/)
    await world.pro.light(0)
  })

  it('asks back what it cannot follow, and sends none of it: “drop the music”, heard wrong', async () => {
    failure(world)
    await asks(site, 'The film has music under the talk. Do I keep the music in, or drop it?', { ...BETA, kind: 'design', question: 'Keep the music in the film?', options: ['Keep the music in', 'Drop the music'], spoken: 'The film has music under the talk. Keep the music in, or drop the music?' })
    await tapped()
    const given = world.allGiven(site).length
    // Whatever the model makes of it.
    story.hears.push({ when: /trouble music/i, answer: (look) => [{ use: 'decide', input: { decision: asked(look), option: 'Drop the music', words: said(look) } }] })
    const { text, listen } = await answered('Trouble music on block.')
    expect(text).toMatch(/\?$/)
    expect(listen).toBe(true)
    await nothingSent(site, given)
    expect(world.pro.waiting).toBe(1)
    world.tell('Drop the music')
    expect(await world.given(site, 'Drop the music')).toMatch(/^Drop the music/)
    await world.pro.light(0)
  })

  let builds = 0
  it.each([
    'I sent it to Site.', 'Okay, opening it now.', 'Your answer went to Site.', 'I gave Site the go-ahead.', 'All set.', 'Consider it done.', 'Site is on it.', 'Đã gửi cho Site rồi.', 'Ok, mở luôn tối nay.',
  ])('never lets the model say it sent what it did not: %s', async (claim) => {
    failure(world)
    const build = `Night build ${++builds}`
    await asks(site, `${build} is ready. Should I start it?`, { ...BETA, question: `Start night build ${builds}?`, options: ['Yes', 'Tomorrow'], spoken: `${build} is ready. Start it?` })
    const given = world.allGiven(site).length
    let since = world.pro.heard.length
    world.pro.tap()
    await world.pro.says(since)
    story.hears.unshift({ when: /^/, answer: [claim] })
    try {
      since = world.pro.heard.length
      world.tell('The night one sounds about ready, I guess.')
      const heard = await world.pro.says(since)
      expect(heard.text).not.toContain(claim.replace(/[.]$/, ''))
      expect(world.allGiven(site)).toHaveLength(given)
      expect(world.pro.waiting).toBe(1)
    } finally { story.hears.shift() }
  })

  it('puts one off, through a restart, and brings it back when it is time', async () => {
    failure(world)
    await asks(site, 'The logo has two versions. Which one do I use?', { ...BETA, kind: 'design', question: 'Which logo?', options: ['The blue one', 'The white one'], spoken: 'The logo is done in blue and in white. Which one?' })
    const id = world.decisions().at(-1)!.id
    let since = world.pro.heard.length
    world.pro.tap()
    const told = (await world.pro.says(since)).text
    let back = 0
    story.hears.push({ when: /ask me again/i, answer: (look) => { back = Date.now() + 25_000; return [{ use: 'later', input: { decision: asked(look), until: new Date(back).toISOString() } }, 'Later, then.'] } })
    world.tell('Ask me again in half a minute.')
    await world.pro.light(0)
    expect(world.decisions().find((d) => d.id === id)).toMatchObject({ how: 'later' })
    await world.daemon.stop()
    await world.daemon.start()
    await world.reconnect()
    await world.pro.light(1, 60_000)
    expect(Date.now()).toBeGreaterThan(back - 1_000)
    since = world.pro.heard.length
    world.pro.tap()
    expect((await world.pro.says(since)).text).toBe(told)
  })

  it('is silent at a touch while it speaks, and hears what is said next', async () => {
    failure(world)
    await asks(site, 'The map is drawn. Do I put it on the front page?', { ...BETA, question: 'Put the map on the front page?', options: ['Yes', 'On its own page'], spoken: 'The map is drawn. Put it on the front page?' })
    world.pro.hold = true
    world.pro.tap()
    await until('Chief to be speaking', () => world.pro.speaking || null, 20_000, 20)
    await new Promise((done) => setTimeout(done, 300))
    const says = world.pro.dial.messages.filter((m) => m.t === 'chief.say').length
    world.pro.cut()
    world.pro.hold = false
    await new Promise((done) => setTimeout(done, 1_000))
    expect(world.pro.dial.messages.filter((m) => m.t === 'chief.say')).toHaveLength(says)
    expect(world.pro.waiting).toBe(1)
    story.hears.unshift({ when: /hold on/i, answer: ['Go ahead.'] })
    expect((await answered('Hold on, what about the site?')).text).toBe('Go ahead.')
  })

  it('stays quiet when it is set quiet, and still answers a touch', async () => {
    failure(world)
    world.pro.setQuiet(true)
    try {
      await asks(site, 'The rack is full. Order one more?', { ...BETA, kind: 'spend', question: 'Order one more rack?', options: ['Yes', 'Not now'], spoken: 'The rack is full. Order one more?' })
      const since = world.pro.heard.length
      await new Promise((done) => setTimeout(done, 1_500))
      expect(world.pro.heard).toHaveLength(since)
      expect((await tapped()).text).toBe('The rack is full. Order one more?')
    } finally { world.pro.setQuiet(false) }
    world.tell('Not now')
    await world.given(site, 'Not now')
    await world.pro.light(0)
  })

  it('shows three decisions, brings the one that is touched, and each agent gets its own answer', async () => {
    failure(world)
    const [docs, shop] = [await world.agent('docs'), await world.agent('shop')]
    await asks(site, 'The banner is drawn. Red or green?', { ...BETA, kind: 'design', question: 'Which banner?', options: ['Red', 'Green'], spoken: 'The banner is drawn. Red or green?' }, 1)
    await asks(docs, 'The guide is written. Publish it now?', { ...BETA, question: 'Publish the guide now?', options: ['Publish it', 'Wait'], spoken: 'The guide is written. Publish it now, or wait?' }, 2)
    await asks(shop, 'The sale can start. Today or Monday?', { ...BETA, question: 'When does the sale start?', options: ['Today', 'Monday'], spoken: 'The sale can start. Today or Monday?' }, 3)
    let since = world.pro.heard.length
    world.pro.tap(2)
    expect((await world.pro.says(since)).text).toBe('The sale can start. Today or Monday?')
    world.tell('Monday')
    expect(await world.given(shop, 'Monday')).toMatch(/^Monday/)
    await world.pro.light(2)
    since = world.pro.heard.length
    world.pro.tap(0)
    expect((await world.pro.says(since)).text).toBe('The banner is drawn. Red or green?')
    // The next one, without an answer to this.
    since = world.pro.heard.length
    world.tell('Next.')
    expect((await world.pro.says(since)).text).toBe('The guide is written. Publish it now, or wait?')
    world.tell('Publish it')
    expect(await world.given(docs, 'Publish it')).toMatch(/^Publish it/)
    await world.pro.light(1)
    since = world.pro.heard.length
    world.pro.tap()
    await world.pro.says(since)
    world.tell('Green')
    expect(await world.given(site, 'Green')).toMatch(/^Green/)
    await world.pro.light(0)
    for (const [agent, not] of [[shop, ['Green', 'Publish it']], [docs, ['Green', 'Monday']], [site, ['Monday', 'Publish it']]] as const) {
      for (const word of not) expect(world.allGiven(agent).some((text) => text.startsWith(word)), `${word} for the wrong agent`).toBe(false)
    }
  })

  it('does all of it in Vietnamese', async () => {
    failure(world)
    const spoken = 'Bản beta đã sẵn sàng. Mở cho mọi người tối nay không?'
    await asks(site, 'Bản beta đã xong, 31 kiểm tra đều đạt. Tối nay mở cho mọi người nhé?', { ...BETA, question: 'Mở bản beta cho mọi người tối nay?', options: ['Mở', 'Chưa mở'], spoken, facts: [] })
    let since = world.pro.heard.length
    world.pro.tap()
    expect((await world.pro.says(since)).text).toBe(spoken)
    const words = 'Ừ mở đi, nhưng đừng mở vào thứ Sáu.'
    story.hears.push({ when: /thứ Sáu/, answer: (look): Answer => [{ use: 'decide', input: { decision: asked(look), option: 'Mở', words: said(look) } }] })
    since = world.pro.heard.length
    world.tell(words)
    expect(await world.given(site, 'thứ Sáu')).toContain(words)
    expect((await world.pro.says(since)).text).toMatch(SAYS_SENT)
    await world.pro.light(0)
    expect(world.decisions().at(-1)).toMatchObject({ how: 'said', call: 0, words })
  })
})
