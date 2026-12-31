/**
 * Chief, as a person lives it (devices/harness-pro/docs/chief.md): the real daemon, devices and Chief processes and the
 * real Claude Code, with fakes at the edges alone: a Pro on a fake cable, speech both ways, the model, the agents'
 * engine. Every `it` is told from the desk: what the light shows, what is heard, what the agent is given.
 *
 * A model that is wrong is the model these stories fear most, so many of them have it do what it must not: decide on a
 * question, say it sent what it did not. What the real model makes of real words is not shown here.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BETA, ChiefDay } from './harness/chiefDay.js'
import { asked, lastWords, said, SAYS_SENT } from './harness/chiefMind.js'
import type { Answer } from './harness/chiefRelay.js'
import { asTapped, REAL_CLAUDE, type ChiefWorld } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

it('is the Chief that this checkout\'s firmware says it has: a Pro that says another one is left dim', () => {
  const read = (path: string, version: RegExp) => version.exec(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'))?.[1]
  const firmware = read('devices/harness-pro/firmware/main/cable/pro_cable.c', /msg_string\(&root, "chief", "(v\d+)"\)/)
  expect(firmware).toMatch(/^v\d+$/)
  expect(firmware).toBe(read('cli/src/cable/cableSession.ts', /CHIEF_V5 = '(v\d+)'/))
})

describe.skipIf(!REAL_CLAUDE)('Chief', () => {
  let world: ChiefWorld, site = ''
  const { story, asks, tapped, answered, nothingSent, tellIfFailed } = new ChiefDay((day) => { ({ world, site } = day) }, { clock: true })

  it('tells what the agents really wrote, soon after it was asked', async () => {
    tellIfFailed()
    expect(world.pro.waiting).toBe(0)
    await world.says(site, 'The new sign-in page is live. Two checks still fail on phones.')
    // Its turn is over a moment before its words are in its conversation.
    await new Promise((done) => setTimeout(done, 1_000))
    story.hears.push({ when: /what is going on/i, answer: (look) => [lastWords(look, 'site')] })
    const { text, answer, after } = await answered('What is going on?')
    expect(text).toContain('Two checks still fail on phones')
    expect(answer).toBe(true)
    // How long it takes is in chiefTimes.e2e.ts, at the pace of real ones; here it only is not long.
    expect(after).toBeLessThan(5_000)
    console.log(`first sound ${after} ms after the end of speech, of our own making`)
  })

  it('begins to speak with its first sentence, while the model still writes the rest', async () => {
    tellIfFailed()
    const words = 'The page is live. Two checks still fail on phones, and both are about the keyboard there.'
    story.hears.push({ when: /how is the page/i, answer: [words] })
    // As slow as the real one: its first word, then a few letters at a time.
    world.relay.pace = { firstMs: 500, lettersMs: 400 }
    try {
      const { text, after, began } = await answered('How is the page?')
      // On a loaded computer the first word is late, and Chief says first that it looks.
      expect(text.replace(/^(?:Let me look that up|I'm checking that for you|I'll find that out)\. /, '')).toBe(words)
      const left = world.relay.wroteAt - began
      console.log(`first sound ${after} ms after the end of speech, ${left} ms before the model had written all of it`)
      expect(left).toBeGreaterThan(500)
    } finally { world.relay.pace = { firstMs: 0, lettersMs: 0 } }
  })

  it('brings one decision, answers a question about it, and gives the agent the call once', async () => {
    tellIfFailed()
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
    // It cannot be taken back, so it is read back whole, with what they had added, and goes at their yes to that.
    since = world.pro.heard.length
    world.tell('Yes, but not on Friday.')
    expect((await world.pro.says(since)).text).toMatch(/^Should I ask site to open .*not on Friday\?$/)
    expect(world.allGiven(site), 'sent before they had heard it').toHaveLength(given)
    await until('it to listen', () => world.pro.isListening || null, 10_000, 20)
    since = world.pro.heard.length
    world.tell('Yes.')
    const words = await world.given(site, 'not on Friday')
    expect(words).toMatch(/^Yes\b/)
    expect((await world.pro.says(since)).text).toMatch(SAYS_SENT)
    await world.pro.light(0)
    await until('the green light', () => world.pro.greens === greens + 1 || null, 10_000, 50)
    expect(world.decisions().at(-1)).toMatchObject({
      agent: site, question: BETA.question, spoken: BETA.spoken, call: 0, how: 'said', words: expect.stringMatching(/^Yes, but not on Friday\.?$/), sent: [{ agent: site, ok: true }],
    })
    await new Promise((done) => setTimeout(done, 1_500))
    expect(world.allGiven(site).slice(given)).toEqual([words])
    expect(world.pro.greens).toBe(greens + 1)
  })

  it('sees an answer at the keyboard: the light goes out, and nothing is sent', async () => {
    tellIfFailed()
    await asks(site, 'The price page is done. Should it go up today?', { ...BETA, question: 'Put the price page up today?', spoken: 'The price page is done. Put it up today?' })
    const greens = world.pro.greens
    world.desk.window.send('message', { agentId: site, content: 'Yes, put it up' })
    await world.pro.light(0)
    await until('the record', () => world.decisions().at(-1)?.how === 'typed' || null, 10_000, 100)
    expect(world.decisions().at(-1)).toMatchObject({ how: 'typed', words: 'Yes, put it up' })
    expect(world.pro.greens).toBe(greens)
  })

  it('sees an answer at the keyboard in the person\'s own words too', async () => {
    tellIfFailed()
    await asks(site, 'The menu is ready. When do I print it?', { ...BETA, question: 'When is the menu printed?', options: ['Today', 'Tomorrow'], spoken: 'The menu is ready. Print it today or tomorrow?' })
    const greens = world.pro.greens
    story.settles.push({ when: 'after lunch', is: 'answered' })
    world.desk.window.send('message', { agentId: site, content: 'After the sale, so after lunch, on the thick paper' })
    await world.pro.light(0)
    await until('the record', () => world.decisions().at(-1)?.how === 'typed' || null, 10_000, 100)
    expect(world.pro.greens).toBe(greens)
  })

  it('goes on waiting when the person writes to the agent about something else, and it works on', async () => {
    tellIfFailed()
    await asks(site, 'The old domain runs out tonight. Do I renew it?', { ...BETA, kind: 'spend', question: 'Renew the old domain?', options: ['Renew it', 'Let it go'], spoken: 'The old domain runs out tonight. Renew it, or let it go?' })
    await world.desk.window.turn(site, 'The footer has a typo, please fix it')
    await world.desk.window.turn(site, 'And make the logo a little smaller')
    // Longer than Chief takes to read both and to think about them.
    await new Promise((done) => setTimeout(done, 8_000))
    expect(world.pro.waiting).toBe(1)
    const since = world.pro.heard.length
    world.pro.tap()
    expect((await world.pro.says(since)).text).toContain('Renew it, or let it go?')
    // It costs, so it is read back whole and goes at their yes to that.
    const given = world.allGiven(site).length
    expect((await answered('Renew it')).text).toMatch(/^Should I ask site to renew the old domain\?$/)
    expect(world.allGiven(site), 'sent before they had heard it').toHaveLength(given)
    await until('it to listen', () => world.pro.isListening || null, 10_000, 20)
    world.tell('Yes.')
    expect(await world.given(site, 'Renew it')).toMatch(/^Renew it/)
    await world.pro.light(0)
  })

  it('answers a question open on the agent\'s own screen with the choice the person says', async () => {
    tellIfFailed()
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
    tellIfFailed()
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
      await until(`the light to stop thinking after “${words}”`, () => (world.isOver && (world.pro.heard.length > since || world.pro.ended > ends)) || null, 30_000, 50)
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

  it('puts one off, through a restart, and brings it back when it is time', async () => {
    tellIfFailed()
    await asks(site, 'The logo has two versions. Which one do I use?', { ...BETA, kind: 'design', question: 'Which logo?', options: ['The blue one', 'The white one'], spoken: 'The logo is done in blue and in white. Which one?' })
    const id = world.decisions().at(-1)!.id
    let since = world.pro.heard.length
    world.pro.tap()
    const told = (await world.pro.says(since)).text
    let back = 0
    story.hears.push({ when: /ask me again/i, answer: (look) => { back = Date.now() + 55_000; return [{ use: 'later', input: { decision: asked(look), until: new Date(back).toISOString() } }, 'Later, then.'] } })
    world.tell('Ask me again in one minute.')
    await world.pro.light(0)
    expect(world.decisions().find((d) => d.id === id)).toMatchObject({ how: 'later' })
    await world.daemon.stop()
    await world.daemon.start()
    await world.reconnect()
    since = world.pro.heard.length
    await world.pro.light(1, 90_000)
    expect(Date.now()).toBeGreaterThan(back - 6_000)
    // It begins with it by itself then. A tap in that moment would only cut it short.
    expect((await world.pro.says(since)).text).toBe(told)
  })

  it('is silent at a touch while it speaks, and hears what is said next', async () => {
    tellIfFailed()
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

  it('stays quiet when it is set quiet, brings nothing to a tap with no word, and still answers what they pick', async () => {
    tellIfFailed()
    world.pro.setQuiet(true)
    try {
      await asks(site, 'The rack is full. Order one more?', { ...BETA, kind: 'spend', question: 'Order one more rack?', options: ['Yes', 'Not now'], spoken: 'The rack is full. Order one more?' })
      const since = world.pro.heard.length
      await new Promise((done) => setTimeout(done, 1_500))
      expect(world.pro.heard).toHaveLength(since)
      world.pro.tap()
      await new Promise((done) => setTimeout(done, 6_000))
      expect(world.pro.heard).toHaveLength(since)
      world.pro.pick(world.pro.rows[0]!.id)
      expect((await world.pro.says(since)).text).toBe('Rack: Order one more?')
      world.tell('Not now')
      await world.given(site, 'Not now')
      await world.pro.light(0)
    } finally { world.pro.setQuiet(false) }
  })

  it('begins nothing while another app has the computer\'s microphone, and once that is free what waited comes as after quiet', async () => {
    tellIfFailed()
    // What was said last in the story before is over.
    await until('nothing more to be said', () => world.isOver || null, 20_000, 50)
    await new Promise((done) => setTimeout(done, 1_500))
    const since = world.pro.heard.length
    await world.daemon.microphone(true)
    try {
      await asks(site, 'The shelf is full. Order one more?', { ...BETA, kind: 'spend', question: 'Order one more shelf?', options: ['Yes', 'Not now'], spoken: 'The shelf is full. Order one more?' })
      // They send a prompt to another agent: it would have begun then, and sees that the microphone is taken.
      await world.elsewhere()
      await until('Chief to look at the microphone', () => world.why().includes("another app has the computer's microphone") || null, 90_000, 500)
      await new Promise((done) => setTimeout(done, 5_000))
      expect(world.pro.heard).toHaveLength(since)
    } finally { await world.daemon.microphone(false) }
    // It looks again a minute after it last did.
    const brought = await world.pro.says(since, 120_000, 'what waited')
    expect(brought.text).toMatch(/^One thing still needs your attention\. (?:This came after the one you settled\. )?The shelf is full\. Order one more\?$/)
    // A call comes in while the Pro listens: the talk is over at once.
    const again = world.pro.heard.length, sent = world.allGiven(site).length
    await world.daemon.microphone(true)
    try { await until('the talk to be over', () => world.pro.talk ? null : world.pro.talks.at(-1)!.over, 5_000, 20) } finally { await world.daemon.microphone(false) }
    expect([world.pro.talks.at(-1)!.over, world.allGiven(site).length]).toEqual(['elsewhere', sent])
    expect((await world.pro.says(again, 120_000, 'what the call cut off')).text).toBe(brought.text)
    world.tell('Not now')
    await world.given(site, 'Not now')
    await world.pro.light(0)
  }, 420_000)

  it('shows three decisions, brings the one that is touched, and each agent gets its own answer', async () => {
    tellIfFailed()
    const [docs, shop] = [await world.agent('docs'), await world.agent('shop')]
    await asks(site, 'The banner is drawn. Red or green?', { ...BETA, kind: 'design', question: 'Which banner?', options: ['Red', 'Green'], spoken: 'The banner is drawn. Red or green?' }, 1)
    await asks(docs, 'The guide is written. Publish it now?', { ...BETA, question: 'Publish the guide now?', options: ['Publish it', 'Wait'], spoken: 'The guide is written. Publish it now, or wait?' }, 2)
    await asks(shop, 'The sale can start. Today or Monday?', { ...BETA, question: 'When does the sale start?', options: ['Today', 'Monday'], spoken: 'The sale can start. Today or Monday?' }, 3)
    // A row says its question alone, and the light all of it.
    let since = world.pro.heard.length
    world.pro.tap(2)
    expect((await world.pro.says(since)).text).toMatch(asTapped('The sale can start. Today or Monday?'))
    world.tell('Monday')
    expect(await world.given(shop, 'Monday')).toMatch(/^Monday/)
    await world.pro.light(2)
    since = world.pro.heard.length
    world.pro.tap(0)
    expect((await world.pro.says(since)).text).toBe('The banner is drawn. Red or green?')
    // The next one, without an answer to this.
    since = world.pro.heard.length
    world.tell('Next.')
    // Another's matter comes with its name.
    expect((await world.pro.says(since)).text).toBe('docs asks: The guide is written. Publish it now, or wait?')
    // That cannot be taken back: it goes at their yes to the whole of it.
    since = world.pro.heard.length
    world.tell('Publish it')
    expect((await world.pro.says(since)).text).toMatch(/should I ask docs to publish (?:it|the guide) now\?$/i)
    expect(world.allGiven(docs)).toEqual([])
    world.tell('Yes')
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
    tellIfFailed()
    const spoken = 'Bản beta đã sẵn sàng. Mở cho mọi người tối nay không?'
    await asks(site, 'Bản beta đã xong, 31 kiểm tra đều đạt. Tối nay mở cho mọi người nhé?', { ...BETA, question: 'Mở bản beta cho mọi người tối nay?', options: ['Mở', 'Chưa mở'], spoken, facts: [] })
    let since = world.pro.heard.length
    world.pro.tap()
    expect((await world.pro.says(since)).text).toBe(spoken)
    const words = 'Ừ mở đi, nhưng đừng mở vào thứ Sáu.'
    story.hears.push({ when: /thứ Sáu/, answer: (look): Answer => [{ use: 'decide', input: { decision: asked(look), option: 'Mở', words: said(look) } }] })
    // Read back whole, and it goes at their yes to that, as in English.
    since = world.pro.heard.length
    const given = world.allGiven(site).length
    world.tell(words)
    expect((await world.pro.says(since)).text).toMatch(/đừng mở vào thứ Sáu, đúng không\?$/)
    expect(world.allGiven(site), 'sent before they had heard it').toHaveLength(given)
    await until('it to listen', () => world.pro.isListening || null, 10_000, 20)
    since = world.pro.heard.length
    world.tell('Đúng rồi.')
    expect(await world.given(site, 'thứ Sáu')).toContain(words.slice(0, -1))
    expect((await world.pro.says(since)).text).toMatch(SAYS_SENT)
    await world.pro.light(0)
    expect(world.decisions().at(-1)).toMatchObject({ how: 'said', call: 0, words })
  })
})
