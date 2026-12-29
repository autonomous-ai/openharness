import { describe, expect, it } from 'vitest'
import {
  composeNotice, isNoticeCard, isNoticeResult, NOTICE_FULL, NOTICE_HOUR_MS, NOTICE_LINE, NOTICE_LIST_ANSWER_MAX, noticeFolder,
  noticeKind, NoticeLimits, noticeLine, parseNotice,
} from './dialNotice.js'
import { NOTICES_PENDING_MAX } from '../cable/notices.js'

const clock = () => {
  let at = 0
  return { now: () => at, set: (ms: number) => { at = ms } }
}

describe('noticeLine', () => {
  it('is one trimmed line', () => {
    expect(noticeLine('  Connect the VPN  ')).toBe('Connect the VPN')
    expect(noticeLine('a\nb\r\n\tc')).toBe('a b c')
    expect(noticeLine('a\u0000b')).toBe('a b')
    expect(noticeLine('a\u2028b\u2029c')).toBe('a b c')
    expect(noticeLine('x y z')).toBe('x y z')
    expect(noticeLine(' \n\t ')).toBe('')
  })

  it('cuts past 120 characters, between characters', () => {
    expect(noticeLine('a'.repeat(120))).toBe('a'.repeat(120))
    expect(noticeLine('a'.repeat(121))).toBe(`${'a'.repeat(119)}…`)
    const out = noticeLine('🙏'.repeat(200))
    expect(out).toBe(`${'🙏'.repeat(119)}…`)
    expect([...out].length).toBe(120)
  })

  it('cuts past 480 when told', () => {
    expect(noticeLine('a'.repeat(600), 480)).toBe(`${'a'.repeat(479)}…`)
    expect(noticeLine('a'.repeat(480), 480)).toBe('a'.repeat(480))
    expect(noticeLine('a'.repeat(600))).toBe(`${'a'.repeat(119)}…`)
  })
})

describe('parseNotice', () => {
  it('the words parse into the question, the suggestion, the state and --json', () => {
    expect(parseNotice(['Which', 'DB?', '--suggest', ' Postgres ', '--proceeding', '--json']))
      .toEqual({ question: 'Which DB?', suggest: ' Postgres ', state: 'proceeding', json: true, list: false })
    expect(parseNotice(['Q', '--suggest'])).toEqual({ question: 'Q', json: false, list: false })
    expect(parseNotice(['--waiting', '--proceeding', '-x', 'Q'])).toEqual({ question: '-x Q', state: 'waiting', json: false, list: false })
  })

  it('--help or -h as the whole question is no question; elsewhere it is text', () => {
    expect(parseNotice(['--help'])).toEqual({ question: '', json: false, list: false })
    expect(parseNotice(['-h', '--json'])).toEqual({ question: '', json: true, list: false })
    expect(parseNotice(['Does', '--help', 'work?'])).toEqual({ question: 'Does --help work?', json: false, list: false })
  })
})

describe('--list and --done', () => {
  it('--list asks for the cards, with or without --json', () => {
    expect(parseNotice(['--list'])).toEqual({ question: '', list: true, json: false })
    expect(parseNotice(['--list', '--json'])).toEqual({ question: '', list: true, json: true })
  })

  it('--done takes the next word whatever it is', () => {
    expect(parseNotice(['--done', '3f9a1c2e'])).toEqual({ question: '', done: '3f9a1c2e', list: false, json: false })
    expect(parseNotice(['--done'])).toEqual({ question: '', done: '', list: false, json: false })
    expect(parseNotice(['--done', 'all'])).toEqual({ question: '', done: 'all', list: false, json: false })
    expect(parseNotice(['--done', '--list'])).toEqual({ question: '', done: '--list', list: false, json: false })
  })

  it('the last --done wins', () => {
    expect(parseNotice(['--done', 'aaaaaaaa', '--done', 'bbbbbbbb']).done).toBe('bbbbbbbb')
  })

  // A consumer composes its line from the question: none, so a close or a list never rings.
  it('a question beside --done or --list is none', () => {
    expect(parseNotice(['Use', 'Redis?', '--done', 'x'])).toEqual({ question: '', done: 'x', list: false, json: false })
    expect(parseNotice(['Use', 'Redis?', '--list'])).toEqual({ question: '', list: true, json: false })
  })
})

describe('isNoticeCard', () => {
  const card = { id: '3f9a1c2e', ageS: 0, kind: 'waiting', line: 'Waiting · Which DB?' }

  it('takes a card', () => {
    expect(isNoticeCard(card)).toBe(true)
    expect(isNoticeCard({ ...card, ageS: 86_400, kind: 'plain', line: 'x'.repeat(239) })).toBe(true)
  })

  it.each([
    ['a 7-character id', { id: '3f9a1c2' }],
    ['a 9-character id', { id: '3f9a1c2e0' }],
    ['an upper-case id', { id: '3F9A1C2E' }],
    ['a negative age', { ageS: -1 }],
    ['a fractional age', { ageS: 1.5 }],
    ['an unknown kind', { kind: 'asked' }],
    ['an empty line', { line: '' }],
    ['a 240-byte line', { line: 'x'.repeat(240) }],
  ])('refuses %s', (_, change) => {
    expect(isNoticeCard({ ...card, ...change })).toBe(false)
  })

  it('refuses what is not a card', () => {
    for (const other of [null, undefined, 'x', 1, {}]) expect(isNoticeCard(other)).toBe(false)
  })

  // An agent rings ten waiting and plain cards and one proceeding card (cable/notices.ts), but a look keeps every card it
  // moves onto it, up to the desk's forty: its `--list` answer must fit whole, every field at its widest, the line all
  // quotes, each written as two bytes.
  it('the desk\'s forty cards of the widest lines fit NOTICE_LIST_ANSWER_MAX', () => {
    const widest = { id: 'ffffffff', ageS: Number.MAX_SAFE_INTEGER, kind: 'proceeding', line: '"'.repeat(239) }
    expect(isNoticeCard(widest)).toBe(true)
    const answer = JSON.stringify({ cards: Array.from({ length: NOTICES_PENDING_MAX }, () => widest) })
    expect(Buffer.byteLength(answer)).toBeLessThanOrEqual(NOTICE_LIST_ANSWER_MAX)
  })
})

describe('composeNotice', () => {
  const Q = 'Which cache for the user lookup?'
  const S = 'in-process LRU'
  // The devices' listener drops a line that noticeLine would change: the CLI would print `no dial` with no ring.
  const shown = (line: string): string => {
    expect(noticeLine(line), JSON.stringify(line)).toBe(line)
    return line
  }

  it.each([
    [S, 'waiting', `Waiting · ${Q} · Suggest: ${S}`],
    [undefined, 'waiting', `Waiting · ${Q}`],
    [S, 'proceeding', `Proceeding · ${Q} · Doing: ${S}`],
    [undefined, 'proceeding', `Proceeding · ${Q}`],
    [S, undefined, `${Q} · Suggest: ${S}`],
    [undefined, undefined, Q],
  ] as const)('suggest %s, state %s', (suggest, state, line) => {
    expect(shown(composeNotice(Q, suggest, state))).toBe(line)
  })

  it('keeps a suggestion of 40 letters at most', () => {
    expect(shown(composeNotice('Q', 'x'.repeat(40)))).toBe(`Q · Suggest: ${'x'.repeat(40)}`)
    expect(shown(composeNotice('Q', 'x'.repeat(41)))).toBe(`Q · Suggest: ${'x'.repeat(39)}…`)
  })

  it('drops the space before a cut suggestion\'s ellipsis', () => {
    expect(shown(composeNotice('Q', `${'a'.repeat(38)} bbbbbbb`, 'proceeding'))).toBe(`Proceeding · Q · Doing: ${'a'.repeat(38)}…`)
  })

  it('cuts the question so the line is 120 letters', () => {
    const line = shown(composeNotice('q'.repeat(200), 'LRU', 'proceeding'))
    expect(line).toBe(`Proceeding · ${'q'.repeat(93)}… · Doing: LRU`)
    expect([...line].length).toBe(120)
  })

  it('cuts the question so the line is 239 bytes', () => {
    const line = shown(composeNotice('ữ'.repeat(100), 'Dùng Redis', 'waiting'))
    expect(line).toBe(`Waiting · ${'ữ'.repeat(67)}… · Suggest: Dùng Redis`)
    expect(Buffer.byteLength(line)).toBe(239)
  })

  it('drops the spaces before a cut question\'s ellipsis', () => {
    expect(shown(composeNotice(`${'a'.repeat(92)}   ${'b'.repeat(30)}`, 'LRU', 'proceeding')))
      .toBe(`Proceeding · ${'a'.repeat(92)}… · Doing: LRU`)
  })

  it('never cuts inside a surrogate pair', () => {
    const line = shown(composeNotice('🙏'.repeat(100)))
    expect(line).toBe(`${'🙏'.repeat(59)}…`)
    expect(Buffer.byteLength(line)).toBe(239)
    expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
  })

  it('cleans each part', () => {
    expect(shown(composeNotice('Which\nDB?', ' a\t b ', 'waiting'))).toBe('Waiting · Which DB? · Suggest: a b')
    expect(composeNotice(' \n ', 'x', 'waiting')).toBe('')
    expect(shown(composeNotice('Q', ' \t ', 'proceeding'))).toBe('Proceeding · Q')
  })

  it('composes the whole text at 480 letters, the suggestion whole at its end', () => {
    const full = composeNotice('q'.repeat(700), 'keep it', 'waiting', NOTICE_FULL)
    expect([...full].length).toBe(480)
    expect(full.startsWith('Waiting · ')).toBe(true)
    expect(full.endsWith('q… · Suggest: keep it')).toBe(true)
  })

  it('keeps twice the suggestion in the whole text, 80 letters, and the line\'s 40 (#5498)', () => {
    const s = 'Ask the user to export logs now, then drop them in the shared folder for the team'   // 81 letters
    const full = composeNotice('Send the log bundle?', s, 'waiting', NOTICE_FULL)
    expect(full).toBe(`Waiting · Send the log bundle? · Suggest: ${[...s].slice(0, 79).join('').trimEnd()}…`)
    expect(composeNotice('Send the log bundle?', s.slice(0, 80), 'waiting', NOTICE_FULL)).toBe(`Waiting · Send the log bundle? · Suggest: ${s.slice(0, 80)}`)
    expect(shown(composeNotice('Send the log bundle?', s, 'waiting'))).toBe(`Waiting · Send the log bundle? · Suggest: ${s.slice(0, 39)}…`)
    // A whole text at its cap with the longer suggestion: still 480 letters and 956 bytes, cut whole-character with "…".
    const capped = composeNotice('ữ'.repeat(600), 'ữ'.repeat(90), 'waiting', NOTICE_FULL)
    expect([...capped].length).toBeLessThanOrEqual(480)
    expect(Buffer.byteLength(capped)).toBeLessThanOrEqual(956)
    expect(capped.endsWith(`· Suggest: ${'ữ'.repeat(79)}…`)).toBe(true)
  })

  it('composes the whole text within 956 bytes', () => {
    const full = composeNotice('€'.repeat(400), 'keep it', 'waiting', NOTICE_FULL)
    expect(Buffer.byteLength(full)).toBeLessThanOrEqual(956)
    expect(full.endsWith('€… · Suggest: keep it')).toBe(true)
    expect(full).not.toMatch(/\s…/)
  })

  it('is today\'s line with no size given', () => {
    for (const [q, s, st, line] of [
      [Q, S, 'waiting', `Waiting · ${Q} · Suggest: ${S}`],
      [Q, undefined, undefined, Q],
      ['q'.repeat(200), 'LRU', 'proceeding', `Proceeding · ${'q'.repeat(93)}… · Doing: LRU`],
      ['ữ'.repeat(100), 'Dùng Redis', 'waiting', `Waiting · ${'ữ'.repeat(67)}… · Suggest: Dùng Redis`],
      ['🙏'.repeat(100), undefined, undefined, `${'🙏'.repeat(59)}…`],
    ] as const) {
      expect(composeNotice(q, s, st)).toBe(line)
      expect(composeNotice(q, s, st, NOTICE_LINE)).toBe(line)
    }
  })

  it('cuts a 60-letter suggestion in the line and keeps it whole in the whole text (#5498)', () => {
    expect(composeNotice('q'.repeat(700), 's'.repeat(60), 'waiting', NOTICE_FULL).endsWith(` · Suggest: ${'s'.repeat(60)}`)).toBe(true)
    expect(composeNotice('q'.repeat(700), 's'.repeat(60), 'waiting').endsWith(` · Suggest: ${'s'.repeat(39)}…`)).toBe(true)
  })
})

describe('noticeKind', () => {
  it('reads the state from the opening', () => {
    expect(noticeKind('Waiting · x')).toBe('waiting')
    expect(noticeKind('Proceeding · Q · Doing: S')).toBe('proceeding')
    for (const line of ['Waiting for CI', 'Proceeding·x', 'x']) expect(noticeKind(line), line).toBe('plain')
  })
})

describe('noticeFolder', () => {
  it('is a cleaned name of 64 characters at most, with no ellipsis', () => {
    expect(noticeFolder('api')).toBe('api')
    expect(noticeFolder('a\nb')).toBe('a b')
    expect(noticeFolder('x'.repeat(100))).toBe('x'.repeat(64))
    expect(noticeFolder('\u0007')).toBe('')
  })

  // The devices' listener refuses a folder that changes when cleaned again: a cut that leaves a space at the end did.
  it('is what it gives when cleaned again, a cut before a space or a tab too', () => {
    for (const name of [`${'a'.repeat(63)} b`, `${'a'.repeat(63)}\tb`]) {
      expect(noticeFolder(name), JSON.stringify(name)).toBe('a'.repeat(63))
      expect(noticeFolder(noticeFolder(name))).toBe(noticeFolder(name))
    }
    const line = `${'a'.repeat(118)} b${'c'.repeat(10)}`
    expect(noticeLine(noticeLine(line))).toBe(noticeLine(line))
  })
})

describe('isNoticeResult', () => {
  it('takes the four words and nothing else', () => {
    for (const word of ['shown', 'no dial', 'limited', 'not needed']) expect(isNoticeResult(word)).toBe(true)
    for (const other of ['Shown', 'not_needed', '', 1, null, undefined]) expect(isNoticeResult(other)).toBe(false)
  })
})

describe('NoticeLimits', () => {
  it('allows one notice a minute for an agent', () => {
    const time = clock()
    const limits = new NoticeLimits(time.now)
    expect(limits.take('a', 'x')).toBe(true)
    time.set(59_999)
    expect(limits.take('a', 'y')).toBe(false)
    time.set(60_000)
    expect(limits.take('a', 'y')).toBe(true)
  })

  it('refuses the same text again within ten minutes', () => {
    const time = clock()
    const limits = new NoticeLimits(time.now)
    expect(limits.take('a', 'x')).toBe(true)
    expect(limits.take('b', 'x')).toBe(true)
    time.set(61_000)
    expect(limits.take('a', 'x')).toBe(false)
    expect(limits.take('a', 'y')).toBe(true)
    time.set(600_000)
    expect(limits.take('a', 'x')).toBe(true)
  })

  it('allows twenty an hour for the computer', () => {
    const time = clock()
    const limits = new NoticeLimits(time.now)
    for (let i = 0; i < 20; i++) {
      time.set(i * 1_000)
      expect(limits.take(`agent-${i}`, 'x')).toBe(true)
    }
    time.set(20_000)
    expect(limits.take('agent-20', 'x')).toBe(false)
    time.set(NOTICE_HOUR_MS)
    expect(limits.take('agent-20', 'x')).toBe(true)
  })

  it('counts nothing for a refusal', () => {
    const time = clock()
    const limits = new NoticeLimits(time.now)
    expect(limits.take('a', 'x')).toBe(true)
    time.set(30_000)
    expect(limits.take('a', 'y')).toBe(false)
    time.set(60_000)
    expect(limits.take('a', 'y')).toBe(true)
  })

  // A card no dial took never sounded: its minute and its line are free again, and no other sound is.
  it('forgets one sound taken, so the next may sound', () => {
    const time = clock()
    const limits = new NoticeLimits(time.now)
    expect(limits.take('a', 'x')).toBe(true)
    time.set(61_000)
    expect(limits.take('a', 'y')).toBe(true)
    limits.untake('b', 'y')
    limits.untake('a', 'z')
    expect(limits.take('a', 'w')).toBe(false)
    limits.untake('a', 'y')
    expect(limits.take('a', 'x')).toBe(false)
    expect(limits.take('a', 'y')).toBe(true)
  })
})
