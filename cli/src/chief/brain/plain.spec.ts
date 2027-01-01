import { describe, expect, it } from 'vitest'
import type { ChiefAgent } from '../types.js'
import { asksDone, sinceSaid, type SentTo, type Since, whetherDone } from './plain.js'

const agent = (name: string, more: Partial<ChiefAgent> = {}): ChiefAgent => ({ id: name, machine: 'm', machineName: 'Studio', name, engine: 'Claude Code', folder: `/work/${name}`, state: 'idle', last: 1, answered: 0, person: 0, personAt: '', at: '2026-12-29T11:40:00.000Z', ...more })
const TEAM = ['Site', 'Docs', 'Mail', 'Cleaner', 'Pumps', 'Shop planner', 'Low mountain bakery business model', 'chief-cable', 'Desk plants', 'Painter 2B'].map((name) => agent(name))
const AT = '2026-12-29T12:00:00.000Z'
const sent = (agent: string, words: string, more: Partial<SentTo> = {}): SentTo => ({ agent, words, at: AT, ok: true, ...more })
const EARLIER = { at: '2026-12-29T11:50:00.000Z' }
const TOLD = [sent('Docs', 'tell docs to use the blue picture', EARLIER), sent('Site', 'tell site to stop until tomorrow')]
const BOTH = [sent('Mail', 'ask mail and docs to hold the letters'), sent('Docs', 'ask mail and docs to hold the letters')]
const asks = (heard: string, told = TOLD): string => asksDone(heard, TEAM, told)?.join(', ') ?? '-'

describe('whether it was done', () => {
  it.each([
    ['did site stop', 'Site'], ['Sorry, what did it say?', 'Site'], ['Oh, wait, did it answer?', 'Site'], ['Excuse me, is Site done?', 'Site'], ['Did Site stop?', 'Site'], ['does it have it', 'Site'], ['has mail answered', 'Mail'], ['did docs get it', 'Docs'], ['did it stop', 'Site'], ['has site stopped yet', 'Site'], ['is site done', 'Site'], ['did it answer', 'Site'], ['any answer from site', 'Site'], ['any word from docs', 'Docs'],
    ['did you tell site to stop', 'Site'], ['have you told docs', 'Docs'], ['did docs use the blue picture', 'Docs'], ['did site do it', 'Site'], ['did it work', 'Site'], ['has it stopped', 'Site'], ['did site reply', 'Site'], ['what did site say', 'Site'], ['did site say anything', 'Site'], ['is it done', 'Site'], ['has it finished', 'Site'], ['and did site stop', 'Site'],
    ['ok did sight get my message', 'Site'], ['did site hear me', 'Site'], ['is it stopped now', 'Site'], ['site has it right', 'Site'], ['does site know', 'Site'], ['did they stop', 'Site'], ['has docs written back', 'Docs'], ['did it get through to docs', 'Docs'], ['did the cleaner stop', 'Cleaner'], ['was site told', 'Site'],
    ['did site actually get it', 'Site'], ['is it still running', 'Site'], ['did the desk plants one stop', 'Desk plants'], ['have you heard back from site', 'Site'], ['did you get an answer from docs', 'Docs'], ['nothing from site yet', 'Site'], ["didn't site stop", 'Site'], ['site done yet', 'Site'], ['did site stop already', 'Site'],
  ])('"%s" is of %s', (heard, whom) => { expect(asks(heard)).toBe(whom) })

  it.each([
    ['site dừng chưa', 'Site'], ['nó nhận chưa', 'Site'], ['nó nhận được chưa', 'Site'], ['mail trả lời chưa', 'Mail'], ['docs nhận chưa', 'Docs'], ['nó dừng chưa', 'Site'], ['site dừng lại chưa', 'Site'], ['nó xong chưa', 'Site'], ['site xong chưa', 'Site'], ['xong chưa', 'Site'], ['nó làm chưa', 'Site'],
    ['site nói gì chưa', 'Site'], ['site có nói gì không', 'Site'], ['docs nói gì', 'Docs'], ['bảo site dừng chưa', 'Site'], ['nhắn docs chưa', 'Docs'], ['đã bảo site dừng chưa', 'Site'], ['em nhắn mail chưa', 'Mail'], ['site có dừng không', 'Site'], ['site biết chưa', 'Site'], ['site nghe chưa', 'Site'], ['nó trả lời chưa', 'Site'], ['nó có trả lời không', 'Site'],
    ['docs dùng bản xanh chưa', 'Docs'], ['con cleaner dừng chưa', 'Cleaner'], ['site dừng rồi hả', 'Site'], ['nó dừng rồi à', 'Site'], ['site phản hồi chưa', 'Site'], ['nó làm xong chưa', 'Site'], ['site hiểu chưa', 'Site'], ['vậy site dừng chưa em', 'Site'],
    ['site ngưng chưa', 'Site'], ['nó dừng thiệt chưa', 'Site'], ['trả lời chưa', 'Site'], ['site chưa trả lời hả', 'Site'], ['site chưa dừng à', 'Site'], ['bên docs nhận chưa', 'Docs'],
  ])('"%s" is of %s', (heard, whom) => { expect(asks(heard, [sent('Docs', 'bảo docs dùng bản xanh', EARLIER), sent('Site', 'bảo site dừng tới mai')])).toBe(whom) })

  it.each([
    // Of something else than what was sent, or more than whether.
    'did site ship the new price page', 'did the tests pass', 'is the page done', 'is the price page live', 'what did site do', 'why did site stop', 'when did site stop', 'how is site doing', 'how did it go', 'who stopped site', 'did site stop or is it still running', 'what is new', 'did site delete the old files', 'is site better than docs', 'is site up', 'is site ok', 'does site need anything', 'did site ask me something', 'can site do it', 'should site stop', 'why didn\'t site answer', 'did you tell site to ship', 'did you tell docs to stop', 'did docs write the letter to the bank',
    // Said, not asked; an order; of nobody.
    'site stopped', 'site has stopped until tomorrow', 'tell site to stop', 'ask site if it stopped', 'site is done', 'stop', 'yes', 'did peter call', 'did you eat', 'did it rain', 'do you have it', 'did i leave the lights on', 'has the mailman come', 'is dinner done', 'what does the letter say', 'did everyone stop',
  ])('"%s" is none', (heard) => { expect(asks(heard)).toBe('-') })

  it.each([
    'site đăng trang giá chưa', 'test qua chưa', 'trang giá xong chưa', 'site làm gì', 'sao site dừng', 'tại sao site dừng', 'site dừng khi nào', 'site sao rồi', 'có gì mới không', 'ai dừng site', 'site dừng hay còn chạy', 'site đồng ý không', 'site có cần gì không', 'sao site chưa dừng', 'em bảo site đăng chưa', 'site ổn không', 'docs xoá file cũ chưa', 'site với docs cái nào nhanh hơn',
    'site dừng rồi', 'bảo site dừng', 'hỏi site dừng chưa', 'dừng', 'ừ', 'mẹ gọi chưa', 'ăn cơm chưa', 'trời mưa chưa', 'em biết không', 'anh khoá cửa chưa', 'thư nói gì', 'tất cả dừng chưa', 'cơm xong chưa', 'đèn tắt chưa', 'mấy giờ rồi', 'còn gì nữa không', 'site bao nhiêu tiền', 'nó là gì',
  ])('"%s" is none', (heard) => { expect(asks(heard)).toBe('-') })

  it.each(['', 'Wait, ', 'Now ', 'Good, ', 'Right, ', 'Okay, '])('"%shave Site use the small picture." is an order, whatever it had been told', (first) => {
    for (const words of ['have Site use the small picture.', 'have it use the small picture.', 'have them use the small picture.', 'have him use the small picture.']) expect(asks(`${first}${words}`, [sent('Site', 'Do not use the small picture.')])).toBe('-')
  })
  it('is of all that the last words went to, and of nobody where nothing was sent and none is named', () => {
    expect(asks('did they hold the letters', BOTH)).toBe('Mail, Docs')
    expect(asks('does it have it', BOTH)).toBe('Mail, Docs')
    expect(asks('did mail hold the letters', BOTH)).toBe('Mail')
    expect(asks('did it stop', [])).toBe('-')
    // Named, and never told: that is the answer.
    expect(asks('did site stop', [])).toBe('Site')
    expect(asks('did site stop', BOTH)).toBe('Site')
    expect(asks('has site answered', BOTH)).toBe('Site')
    // Of its own work nothing was told: that is no answer to whether it is done.
    expect(asks('is site done', BOTH)).toBe('-')
    // Told something else since: it is that they would hear of.
    expect(asks('did docs stop', TOLD)).toBe('-')
  })
})

describe('what became of it', () => {
  const one = (more: Partial<Since> = {}): Since => ({ who: 'Site', state: 'idle', sent: { ok: true }, ...more })
  it.each<[string, Since[], string, string]>([
    ['has it, and is still', [one()], "Site has it, and hasn't written since.", 'Site nhận rồi, chưa viết gì thêm.'],
    ['is at work', [one({ state: 'working' })], 'Site has it, and is at work.', 'Site nhận rồi, đang làm.'],
    ['wrote since', [one({ wrote: '**Stopped.** I go on tomorrow at nine.\n\n- the tests are green' })], 'Site has it, and wrote: Stopped.', 'Site nhận rồi, và viết: Stopped.'],
    ['was not told', [one({ sent: undefined, state: 'working' })], "Site wasn't told. It is at work.", 'Chưa nhắn gì cho Site. Nó đang làm.'],
    ['was not told, and failed', [one({ sent: undefined, state: 'failed' })], "Site wasn't told. It stopped on a failure.", 'Chưa nhắn gì cho Site. Nó dừng vì lỗi.'],
    ['did not get it', [one({ sent: { ok: false } })], 'It did not reach Site.', 'Chưa gửi được cho Site.'],
    ['gets it later', [one({ sent: { ok: true, held: true }, state: 'working' })], 'Site is busy, and gets it when it finishes.', 'Site đang bận, làm xong sẽ nhận được.'],
    ['asks', [one({ state: 'asking' })], 'Site has it, and asks you something now.', 'Site nhận rồi, và đang hỏi lại.'],
    ['two alike', [one(), one({ who: 'Docs' })], "Site and Docs have it, and haven't written since.", 'Site và Docs nhận rồi, chưa viết gì thêm.'],
    ['two apart', [one(), one({ who: 'Docs', wrote: 'Held.' })], "Site has it, and hasn't written since. Docs has it, and wrote: Held.", 'Site nhận rồi, chưa viết gì thêm. Docs nhận rồi, và viết: Held.'],
  ])('%s', (_, all, en, vi) => { expect([sinceSaid(all, 'en'), sinceSaid(all, 'vi')]).toEqual([en, vi]) })
  // "What did Docs say?" "Docs wasn't told. It is not at work.": nobody had asked that. What it wrote is another question.
  it('is no answer to what an agent wrote that was never told anything', () => {
    const agents = [agent('Docs'), agent('Site')], none: SentTo[] = [], told: SentTo[] = [{ agent: agents[0]!.id, at: '2026-12-29T10:00:00.000Z', words: 'use the short title', ok: true }]
    for (const words of ['What did Docs say?', 'what has Docs written', 'did Docs say anything', 'any news from Docs?', 'anything from Docs?', 'what is Docs saying', 'Docs nói gì?', 'Docs viết gì']) {
      expect(whetherDone(words, agents, none), words).toBeUndefined()
      expect(whetherDone(words, agents, told), words).toMatchObject({ whom: [agents[0]!.id] })
    }
    for (const words of ['did Docs get it', 'was Docs told', 'did Docs answer', 'any answer from Docs?', 'Docs nhận được chưa']) expect(whetherDone(words, agents, none), words).toMatchObject({ whom: [agents[0]!.id] })
  })
  it('and says whether it did it where that is what they ask', () => {
    expect([sinceSaid([one({ state: 'working' })], 'en', true), sinceSaid([one({ state: 'working' })], 'vi', true)]).toEqual([expect.stringMatching(/^\S+ has your word, and is still at work\.$/), expect.stringMatching(/^\S+ nhận rồi, vẫn đang làm\.$/)])
    expect(sinceSaid([one({ state: 'idle' })], 'en', true)).toMatch(/^Not that I know\. .+ has your word, and hasn't written since\.$/)
    // What it wrote tells more.
    expect(sinceSaid([one({ state: 'idle', wrote: 'I stopped the cleaning.' })], 'en', true)).toMatch(/I stopped the cleaning/)
  })

  it('is short, whatever it wrote', () => {
    const said = sinceSaid([one({ wrote: `I looked at ${'every page of it and '.repeat(40)} that is all` })], 'en')
    expect(said.length).toBeLessThan(180)
    expect(said).toMatch(/…$/)
  })
})
