/** How Chief goes about what waits: kept once for the person, and changed by saying so. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book, empty, none } from '../shared/book.js'
import type { Mode } from '../types.js'
import { asksMode, MODE_SAID, openMode } from './mode.js'

let folders: string[]
const folder = (): string => { const made = mkdtempSync(join(tmpdir(), 'chief-mode-')); folders.push(made); return made }
beforeEach(() => { folders = [] })
afterEach(() => { for (const one of folders) rmSync(one, { recursive: true, force: true }) })

describe('the mode', () => {
  it('is advice for everybody, until they go to another; and that one after a restart', () => {
    const its = folder(), modes = openMode(new Book(its)), told: Mode[] = []
    modes.follow((mode) => told.push(mode))
    expect(modes.get()).toBe('advice')
    modes.set('auto')
    // The same once more writes nothing.
    modes.set('auto')
    expect([modes.get(), told, readFileSync(join(its, 'settings.jsonl'), 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { mode: string }).mode)]).toEqual(['auto', ['auto'], ['auto']])
    expect(openMode(new Book(its)).get()).toBe('auto')
  })
  it('is one on every computer of theirs: the newest word stands, wherever it was said', () => {
    let at = Date.parse('2026-12-30T05:00:00Z')
    const clock = (): number => at, [here, there] = [new Book(folder(), clock), new Book(folder(), clock)], [mine, theirs] = [openMode(here), openMode(there)], told: Mode[] = []
    theirs.follow((mode) => told.push(mode))
    const share = (from: Book, to: Book): void => { to.take({ ...empty(), settings: from.after(to.have(), 1_000_000).lines.settings }, to.have()) }
    mine.set('auto'); share(here, there); theirs.shared()
    expect(theirs.get()).toBe('auto')
    at += 1_000
    theirs.set('ask'); share(there, here); mine.shared()
    expect([mine.get(), theirs.get(), told]).toEqual(['ask', 'ask', ['auto', 'ask']])
    // Said before that at a computer that was off, and heard of after it.
    const late = new Book(folder(), () => at - 60_000), off = openMode(late)
    off.set('auto'); share(late, here); mine.shared()
    expect(mine.get()).toBe('ask')
    expect(none()).toBeDefined()
  })
  it('leaves how loud a Pro is as it is, and is no matter of that', () => {
    const its = folder(), book = new Book(its)
    book.write('settings', { pro: '0123456789abcdef', volume: 7 })
    const modes = openMode(new Book(its))
    expect(modes.get()).toBe('advice')
    modes.set('ask')
    book.write('settings', { pro: '0123456789abcdef', volume: 4 })
    expect(openMode(new Book(its)).get()).toBe('ask')
  })
})

describe('by voice', () => {
  it.each<[Mode, string[]]>([
    ['auto', ['Go to auto.', 'Switch to auto', 'Auto mode, please.', 'Turn on auto', 'Put it on auto.', 'Okay, use auto.', 'Can you go to auto?', 'Chief, could you switch to auto please?', 'Set it to automatic', 'Auto on.', 'Go to otto.', 'Back to auto', 'You can decide for me from now on.', 'Handle things yourself from now on.', 'Chuyển sang auto.', 'Bật auto đi em.', 'Để auto đi.', 'Bật chế độ tự động.', 'Chuyển qua ô tô.', 'Từ giờ em tự quyết đi.'.replace('Từ giờ em tự quyết đi.', 'Em cứ tự quyết từ giờ.')]],
    ['advice', ['Go to advice.', 'Give me your advice.', 'Advice mode.', 'Advice, please.', 'Switch back to advice', 'Tell me what you would do from now on.', 'Advise me.', 'Cho anh lời khuyên.', 'Bật chế độ tư vấn', 'Góp ý cho anh đi em.', 'Chuyển về advice đi.']],
    ['ask', ['Just ask me.', 'Go to ask.', 'Ask mode.', 'Switch to ask', 'Just the question, please.', 'No advice.', 'Stop giving advice.', 'Skip the advice', "Don't tell me what you'd do.", 'Keep your advice to yourself.', 'Hỏi thôi.', 'Cứ hỏi anh thôi.', 'Khỏi khuyên.', 'Chuyển sang hỏi thôi.'.replace(' thôi', '')]],
  ])('to %s', (mode, words) => { for (const one of words) for (const now of ['advice', 'auto', 'ask'] as const) expect([one, asksMode(one, now)]).toEqual([one, mode]) })
  it('out of auto, and with nothing said against its advice, back to that', () => {
    for (const words of ["Don't decide for me.", "Don't decide anything by yourself anymore.", 'Stop deciding for me.', 'Ask me first.', 'Always ask me.', 'Turn auto off.', 'No more auto.', 'Tắt auto đi.', 'Đừng tự quyết nữa.', 'Hỏi anh trước.']) {
      expect([words, asksMode(words, 'auto'), asksMode(words, 'ask'), asksMode(words, 'advice')]).toEqual([words, 'advice', 'ask', 'advice'])
    }
  })
  it('or which it is', () => {
    for (const words of ['Which mode are you in?', 'What mode is this?', "What's your mode?", 'Are you on auto?', 'Is auto on?', 'Are you still in auto mode?', 'Đang ở chế độ nào?', 'Chế độ gì vậy em?'.replace(' em', ''), 'Em đang auto hả?']) expect([words, asksMode(words, 'advice')]).toEqual([words, 'which'])
  })
  // What stands before them is theirs to answer, and an order is an agent's: none of these changes how Chief goes about everything.
  it('and nothing else is one', () => {
    for (const words of [
      'You decide.', 'Decide for me.', 'Do it yourself.', 'Ask Docs.', 'Ask me tomorrow.', 'Ask me again later.', 'Ask Tom.', 'Just ask Docs.', 'What would you do?', 'Your advice?', 'What is your advice on this?', 'Is it automatic?', 'Make the lamp automatic.', 'Turn on the auto save.',
      'Tell Site to go to auto.', 'Tell Docs to stop asking.', 'Turn it on.', 'Turn it off.', 'Go ahead.', 'Go on.', 'Go to sleep.', 'Yes.', 'No.', 'Just do it.', 'Just the blue one.', 'Only the question marks.', 'Which one?', 'What mode is the camera in?', 'Is the car on?', 'The auto shop is closed.', 'My car is an automatic.',
      'Em quyết đi.', 'Tùy em.', 'Tự làm đi.', 'Hỏi Docs đi.', 'Hỏi thử xem.', 'Mai hỏi lại.', 'Hỏi vợ anh đã.', 'Đi ô tô.', 'Ô tô đâu?', 'Bật đèn.', 'Tắt đi.', 'Để đó.', 'Chuyển sang màu xanh.', 'Đang làm gì vậy?', 'Em nghĩ sao?', 'Khỏi.', 'Thôi.', '',
    ]) for (const now of ['advice', 'auto', 'ask'] as const) expect([words, asksMode(words, now)]).toEqual([words, undefined])
  })
  it('says how it goes from now on, in one breath', () => {
    for (const said of Object.values(MODE_SAID).flatMap((one) => Object.values(one))) expect(said.replace(/^\[\w+\] /, '').split(' ').length).toBeLessThanOrEqual(10)
  })
  // In an office "auto" may be a car, and "advice" anybody's.
  it('one word is enough right after Chief said how it is, and is nothing by itself', () => {
    for (const [words, mode] of [['Auto.', 'auto'], ['Okay, auto.', 'auto'], ['Advice.', 'advice'], ['Ask.', 'ask'], ['Tự động.', 'auto']] as const) {
      expect([words, asksMode(words, 'advice'), asksMode(words, 'advice', "Advice. I ask, and say what I'd do.")]).toEqual([words, undefined, mode])
    }
  })
})
