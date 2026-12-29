import { describe, expect, it } from 'vitest'
import { asksView, MOST_LETTERS, outcomeSaid, sayable, shortOf, tongueOf, withoutClaims } from './speech.js'

describe('what an agent took is said by code alone', () => {
  it.each([
    "I'm sending PM the go-ahead.", 'Sent.', 'Sent to Site.', "I've told Site to wait.", 'I told Site.', 'Okay, I have passed that on to Docs.', "I'll let the team know.",
    "It's on its way.", 'Done.', 'Done!', 'All done.', 'Got it, sending it now.', 'Your answer has been sent.', 'That is sent.', 'Message delivered.', 'Site has been told.',
    'Site now has your answer.', 'Will do.', 'Consider it done.', 'I just forwarded it.', 'Recorded.', 'I am telling Docs now.', "Sure, I'll tell them.",
    'Đã gửi.', 'Em đã gửi cho Site rồi.', 'Đang báo cho Docs.', 'Gửi rồi.', 'Xong.', 'Vâng, sẽ nhắn cho Site.', 'Được rồi, đã báo Site.',
  ])('takes out "%s"', (claim) => {
    expect(withoutClaims(`${claim} The site is live.`)).toEqual({ text: 'The site is live.', claimed: true })
  })

  it.each([
    'I told you this morning: the beta is ready.', 'Site sent the invoice to the client yesterday.', 'The docs agent finished the page.', 'It says the tests pass.',
    'Nobody has said yet.', 'Two things need you.', 'Site is done with the sign-in.', 'The deploy is not done yet.', 'Do you want it sent to Site?',
    'Bản beta xong rồi, đang chờ quyết định.', 'Site báo là test đã qua.', 'Chưa ai nói gì.', 'Later, then.', 'Got it, nothing on Fridays.',
  ])('leaves "%s"', (fact) => {
    expect(withoutClaims(fact)).toEqual({ text: fact, claimed: false })
  })

  it('says sent of what an agent took, and of nothing else', () => {
    const site = { who: 'Site', ok: true }, docs = { who: 'Docs', ok: true }
    expect(outcomeSaid([site], 'en')).toBe('Sent.')
    expect(outcomeSaid([site, docs], 'en')).toBe('Sent to both.')
    expect(outcomeSaid([site], 'vi')).toBe('Đã gửi.')
    expect(outcomeSaid([], 'en')).toBe('')
    for (const tongue of ['en', 'vi'] as const) {
      expect(outcomeSaid([{ ...site, held: true }], tongue)).not.toMatch(/sent|đã gửi/i)
      expect(outcomeSaid([{ who: 'Site', ok: false, reason: 'It has stopped' }], tongue)).not.toMatch(/\bsent|đã gửi/i)
    }
    expect(outcomeSaid([{ ...site, held: true }], 'en')).toBe('Site is busy, and gets it when it finishes.')
    expect(outcomeSaid([{ who: 'Site', ok: false, reason: 'It has stopped' }], 'en')).toBe('That did not reach Site. It has stopped.')
    expect(outcomeSaid([site, { who: 'Docs', ok: false }], 'en')).toBe('Sent to Site. That did not reach Docs.')
    expect(outcomeSaid([site, { who: 'Docs', ok: false }], 'vi')).toBe('Đã gửi cho Site. Chưa gửi được cho Docs.')
  })

  it('names who got an order, which may have gone to the wrong one', () => {
    expect(outcomeSaid([{ who: 'Site', ok: true, name: true }], 'en')).toBe('Sent to Site.')
    expect(outcomeSaid(['A', 'B', 'C', 'D', 'E'].map((who) => ({ who, ok: true, name: true })), 'en')).toBe('Sent to A, B and 3 others.')
  })
})

describe('what is said aloud', () => {
  it('has no marks, links or ids in it', () => {
    expect(sayable('**Site** is live at https://example.com/x (d12).\n- `npm test` passes\n1. [Docs](http://a.b) next')).toBe('Site is live at. npm test passes Docs next')
    expect(sayable('d12: the beta is ready')).toBe('the beta is ready')
  })
  it('is whole sentences, no longer than a clip', () => {
    const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`).join(' ')
    expect(sayable(long).length).toBeLessThanOrEqual(MOST_LETTERS)
    expect(sayable(long)).toMatch(/is here\.$/)
    expect(sayable('word '.repeat(200)).length).toBeLessThanOrEqual(MOST_LETTERS)
    expect(sayable('Version 1.2 is out. Site has it.', 20)).toBe('Version 1.2 is out.')
  })
  it('is in the language they spoke', () => {
    expect(tongueOf('mở bản beta đi')).toBe('vi')
    expect(tongueOf('open the beta', 'vi')).toBe('en')
    expect(tongueOf('OK', 'vi')).toBe('vi')
    expect(tongueOf('ok')).toBe('en')
  })
})

describe('what they asked for', () => {
  it.each(['what would you do', 'What do you think?', "what's your pick", 'which one would you choose', 'should we open it', 'any advice?', 'what do you recommend',
    'theo em thì sao', 'em nghĩ sao', 'nên chọn cái nào', 'có nên mở không?', 'cho xin ý kiến'])('hears "%s" as a call for its own view', (text) => {
    expect(asksView(text)).toBe(true)
  })
  it.each(['yes', 'open it', "what's Site doing", 'what do you need from me', 'what do you know about the site', 'how many checks passed', 'mở đi', 'Site tới đâu rồi', 'tell Docs to wait'])('does not hear one in "%s"', (text) => {
    expect(asksView(text)).toBe(false)
  })
  it('knows the few words that need no model, and only when they are all there is', () => {
    expect(shortOf('Next.')).toBe('next')
    expect(shortOf("Okay Chief, what's next?")).toBe('next')
    expect(shortOf('tiếp theo đi')).toBeUndefined()
    expect(shortOf('Tiếp theo')).toBe('next')
    expect(shortOf('Later, please')).toBe('later')
    expect(shortOf('để sau nhé')).toBe('later')
    expect(shortOf('say that again')).toBe('again')
    expect(shortOf('never mind')).toBe('nothing')
    expect(shortOf('next week is fine')).toBeUndefined()
    expect(shortOf('do the docs later')).toBeUndefined()
  })
})
