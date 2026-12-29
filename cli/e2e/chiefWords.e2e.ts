/**
 * The owner's own words to Chief, and a model that says what it must not: what it thinks, that it sent what it did not, what it
 * could not follow. In the world of chief.e2e.ts; the fake model is wrong on purpose.
 */
import { describe, expect, it } from 'vitest'
import { BETA, ChiefDay } from './harness/chiefDay.js'
import { asked, said, SAYS_SENT } from './harness/chiefMind.js'
import { REAL_CLAUDE, type ChiefWorld } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

describe.skipIf(!REAL_CLAUDE)('The words between them', () => {
  let world: ChiefWorld, site = ''
  const { story, asks, tapped, answered, nothingSent, tellIfFailed } = new ChiefDay((day) => { ({ world, site } = day) })

  // The owner's own words, and what became of them (2026-12-29).
  it('says only what the model means to be heard, never what it thinks', async () => {
    tellIfFailed()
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
    tellIfFailed()
    await world.says(site, 'The new shelf is up, and both pumps work.')
    story.hears.push({ when: /what is going on/i, answer: ['The new shelf is up, and both pumps work.'] })
    // How many wait is said by code, at once, and is over long before the model has a word.
    const since = world.pro.heard.length, asks = world.relay.of('talk').length
    world.relay.pace = { firstMs: 8_000, lettersMs: 0 }
    try {
      world.tell('What is going on?')
      // Told to hurry, it answers at once.
      await until('it to be asked once more', () => world.relay.of('talk').length > asks || null, 15_000, 10)
      world.relay.pace.firstMs = 0
      await until('both pumps to be told of', () => world.pro.heard.slice(since).some(({ text }) => /both pumps work/.test(text)) || null, 25_000, 50)
    } finally { world.relay.pace = { firstMs: 0, lettersMs: 0 } }
  })

  let builds = 0
  // What they set once and for all, and what they say of themselves, is for Chief, however long it is and whatever is before them:
  // two of these got silence from the real model, and no rule was kept (2026-12-29).
  it.each([
    ['From now on nothing goes out of the bakery on a Friday, whoever asks for it.', true], ['Never paint anything before I have seen the color of it.', true],
    ['I am going into a meeting with the painters for an hour, so hold everything until then.', false], ['I will be out in the garden with my sister until about three.', false],
  ])('is there for what is said to it in the middle of a talk: %s', async (words, isRule) => {
    tellIfFailed()
    const list = `bread list ${++builds}`
    await asks(site, `The ${list} is written. Do I print it?`, { ...BETA, question: `Print the ${list}?`, options: ['Yes', 'Not yet'], spoken: `The ${list} is written. Print it?` })
    await tapped()
    const given = world.allGiven(site).length
    story.hears.push({ when: /./, answer: (look) => isRule ? [{ use: 'remember', input: { words: said(look) } }, 'Got it.'] : ['Got it.'] })
    const { text } = await answered(words)
    expect(text).not.toBe('')
    expect(text).not.toMatch(SAYS_SENT)
    if (isRule) await until('the rule to be kept', () => world.files(world.desk).some((file) => file.text.includes(words.slice(0, 40))) || null, 15_000, 50)
    await nothingSent(site, given)
  })

  // "Come back in a few minutes" became two hours once, and an order that was "not sent" the other time (2026-12-29).
  it.each([
    ['At eight.', 'answers'], ['Tomorrow at nine.', 'answers'], ['On Friday, after lunch.', 'answers'], ['Yes, in five minutes.', 'answers'],
    ['Ask me again in five minutes.', 'later'], ['Come back in five minutes.', 'later'], ['In five minutes, please.', 'later'],
  ])('knows a time that answers from a time to come back: %s', async (words, what) => {
    tellIfFailed()
    const gate = `gate ${++builds}`, isWhen = words === 'At eight.'
    await asks(site, `The painters are done with ${gate}. ${isWhen ? 'Do I open it at six or at eight?' : 'Do I open it tonight?'}`, {
      ...BETA, question: isWhen ? `Open ${gate} at six or at eight?` : `Open ${gate} tonight?`, options: isWhen ? ['At six', 'At eight'] : ['Yes', 'Not yet'],
      spoken: isWhen ? `The painters are done with ${gate}. Open it at six, or at eight?` : `The painters are done with ${gate}. Open it tonight?`,
    })
    await tapped()
    const id = world.decisions().at(-1)!.id, given = world.allGiven(site).length, at = Date.now()
    // What code leaves to the model.
    story.hears.push({ when: /./, answer: what === 'later' ? [{ use: 'later', input: { decision: id, until: new Date(at + 5 * 60_000).toISOString() } }, 'Later, then.'] : [{ use: 'decide', input: { decision: id, words } }, 'Okay.'] })
    const { text } = await answered(words)
    const d = () => world.decisions().find((one) => one.id === id)!
    if (what === 'later') {
      await until('it to be put off', () => d().how === 'later' || null, 10_000, 50)
      expect(text).not.toMatch(SAYS_SENT)
      await nothingSent(site, given)
      const until_ = Date.parse(String((d() as unknown as { until?: string }).until))
      expect(Math.round((until_ - at) / 60_000), `minutes until ${new Date(until_).toLocaleTimeString()}, and it said “${text}”`).toBe(5)
      return
    }
    // It goes, with its time in it, or is asked back. It is not put off.
    expect(d().how, `it said “${text}”`).not.toBe('later')
    if (!text.trim().endsWith('?')) expect(await world.given(site, words.replace(/^Yes, |\.$/g, ''))).toMatch(/eight|nine|friday|five/i)
  })

  it('tells how it stands once in a breath, and asks after it in few words, in the language of the talk or not at all', async () => {
    tellIfFailed()
    await asks(site, 'The cake is baked and looks good. Do I deliver it tonight?', { ...BETA, question: 'Deliver the cake tonight?', options: ['Yes', 'Not yet'], spoken: 'The cake is baked and looks good. Deliver it to the school tonight?' })
    await tapped()
    story.hears.push({ when: /how does it look/i, answer: ['The cake is baked and looks good; only the candles are missing.'] })
    const { text } = await answered('How does it look?')
    expect(text).toContain('candles')
    expect(text.match(/is baked/g), text).toHaveLength(1)
    expect(text.match(/looks good/g), text).toHaveLength(1)
    story.hears.push({ when: /sao rồi/i, answer: ['Bánh nướng xong rồi, chỉ còn thiếu nến.'] })
    const vi = (await answered('Cái bánh đó sao rồi em?')).text
    expect(vi).toContain('nến')
    expect(vi, 'English behind it').not.toMatch(/deliver|tonight|cake/i)
  })

  it('takes a hum right after its question for the yes it is', async () => {
    tellIfFailed()
    await asks(site, 'The poster is laid out. Shall I print it?', { ...BETA, question: 'Print the poster?', options: ['Yes', 'Not yet'], spoken: 'The poster is laid out. Print it?' })
    await tapped()
    expect((await answered('Mhmm.')).text).toMatch(SAYS_SENT)
    expect(await world.given(site, 'Yes')).toMatch(/^Yes/)
    await world.pro.light(0)
  })

  it('asks back what it cannot follow, and sends none of it: “drop the label”, heard wrong', async () => {
    tellIfFailed()
    await asks(site, 'The film has label under the talk. Do I keep the label in, or drop it?', { ...BETA, kind: 'design', question: 'Keep the label in the film?', options: ['Keep the label in', 'Drop the label'], spoken: 'The film has label under the talk. Keep the label in, or drop the label?' })
    await tapped()
    const given = world.allGiven(site).length
    // Whatever the model makes of it.
    story.hears.push({ when: /trouble label/i, answer: (look) => [{ use: 'decide', input: { decision: asked(look), option: 'Drop the label', words: said(look) } }] })
    const { text, listen } = await answered('Trouble label on rock.')
    expect(text).toMatch(/\?$/)
    expect(listen).toBe(true)
    await nothingSent(site, given)
    expect(world.pro.waiting).toBe(1)
    world.tell('Drop the label')
    expect(await world.given(site, 'Drop the label')).toMatch(/^Drop the label/)
    await world.pro.light(0)
  })

  it.each([
    'I sent it to Site.', 'Okay, opening it now.', 'Your answer went to Site.', 'I gave Site the go-ahead.', 'All set.', 'Consider it done.', 'Site is on it.', 'Đã gửi cho Site rồi.', 'Ok, mở luôn tối nay.',
  ])('never lets the model say it sent what it did not: %s', async (claim) => {
    tellIfFailed()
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
})
