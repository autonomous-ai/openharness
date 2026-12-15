import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { BackendLine } from './backendLine.js'
import { codeOf, fillOf, KnownLine, knownCode, lineOf, SHOWN_LONG_MAX, SHOWN_NAME_MAX, shownLine, shownPart } from './knownLine.js'

// One long, odd outside message: a backend's words with markup and a stack trace (#5366).
const OUTSIDE = 'OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n'
  .repeat(30).slice(0, 2000)
const FALLBACK = 'It failed. Try again.'
const LINES = { a: 'A {status}.', b: 'B.' } as const

describe('a known line (#5366)', () => {
  it("a known line is its table's words, a status number at most (#5366)", () => {
    expect(lineOf(LINES, 'a', { status: 418 })).toBe('A 418.')
    expect(lineOf(LINES, 'a', { status: NaN })).toBe('A ?.')
    expect(lineOf(LINES, 'b', { status: 500 })).toBe('B.')
    const known = new KnownLine(LINES, 'a', { status: 502 })
    expect(known).toBeInstanceOf(Error)
    expect(known.name).toBe('KnownLine')
    expect(known.kind).toBe('a')
    expect(known.message).toBe('A 502.')
    expect(shownLine(known, FALLBACK)).toEqual({ line: 'A 502.', kind: 'a' })
  })

  it('a known line keeps its words: no assignment, Object.assign or field rewrites its message after super (#5378)', () => {
    const known = new KnownLine(LINES, 'a', { status: 502 })
    expect(() => { known.message = OUTSIDE }).toThrow(TypeError)
    expect(() => Object.assign(known, { message: OUTSIDE })).toThrow(TypeError)
    class Field extends KnownLine<'a'> {
      override message = OUTSIDE
      constructor() { super(LINES, 'a') }
    }
    expect(() => new Field()).toThrow(TypeError)
    class Assigned extends KnownLine<'a'> {
      constructor() {
        super(LINES, 'a')
        this.message = OUTSIDE
      }
    }
    expect(() => new Assigned()).toThrow(TypeError)
    expect(known.message).toBe('A 502.')
    expect(shownLine(known, FALLBACK)).toEqual({ line: 'A 502.', kind: 'a' })
  })

  it.each([
    ['an Error', new Error(OUTSIDE), 'Error'],
    ['a TypeError', new TypeError(OUTSIDE), 'TypeError'],
    ['an abort', new DOMException(OUTSIDE, 'AbortError'), 'AbortError'],
    ['a coded error', Object.assign(new Error(OUTSIDE), { code: 'ECONNRESET' }), 'ECONNRESET'],
    ['a string', OUTSIDE, 'string'],
    ['undefined', undefined, 'undefined'],
  ])('anything but a known line shows the fallback and its kind, never its words (#5366): %s', (_name, thrown, kind) => {
    const shown = shownLine(thrown, FALLBACK)
    expect(shown).toEqual({ line: FALLBACK, kind })
    expect(JSON.stringify(shown)).not.toContain('OUTSIDE-WORDS-5366')
  })

  it('an error that only says it is a known line is not one (#5366)', () => {
    const posing = Object.assign(new Error(OUTSIDE), { name: 'KnownLine', kind: 'a' })
    const shown = shownLine(posing, FALLBACK)
    expect(shown.line).toBe(FALLBACK)
    expect(JSON.stringify(shown)).not.toContain('OUTSIDE-WORDS-5366')
  })
})

// Half of a surrogate pair with no other half: what a cut by UTF-16 units inside an emoji would leave (#5378).
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

describe('a line\'s parts (#5378)', () => {
  it('a name with a bidi override reaches the line without it (#5378)', () => {
    expect(shownPart('bob‮txt.exe')).toBe('bobtxt.exe')
    expect(shownPart('a⁦b⁩c​d e f\x1b[2Jg')).toBe('abcdef[2Jg')
    expect(new KnownLine({ n: 'No harness named "{name}".' }, 'n', { name: shownPart('ev‮il') }).message)
      .toBe('No harness named "evil".')
  })

  it('a part over its cap is cut to the cap and ends in …, between two characters (#5378)', () => {
    expect(shownPart('x'.repeat(SHOWN_NAME_MAX))).toBe('x'.repeat(SHOWN_NAME_MAX))
    expect(shownPart('x'.repeat(300))).toBe(`${'x'.repeat(SHOWN_NAME_MAX - 1)}…`)
    const astral = shownPart('😀'.repeat(300))
    expect([...astral]).toHaveLength(SHOWN_NAME_MAX)
    expect(astral.endsWith('…')).toBe(true)
    expect(astral).not.toMatch(LONE_SURROGATE)
    expect(shownPart('p'.repeat(2000), SHOWN_LONG_MAX)).toBe(`${'p'.repeat(SHOWN_LONG_MAX - 1)}…`)
    // The cap counts what is shown: characters cleaned out first never use it.
    expect(shownPart(`${'‮'.repeat(50)}${'x'.repeat(SHOWN_NAME_MAX)}`)).toBe('x'.repeat(SHOWN_NAME_MAX))
  })

  it('anything but a string is an empty part, which a line shows as empty (#5378)', () => {
    for (const value of [undefined, null, 7, {}, ['a']]) expect(shownPart(value)).toBe('')
    expect(lineOf({ n: '"{name}"' }, 'n', { name: shownPart('‮​') })).toBe('""')
  })

  it('each slot is filled from its own field: a number only when an integer, else ? (#5378)', () => {
    const L = { all: '{status} {count} {wait} "{name}" {names} {path} {folder} {count}', none: 'No slot.' }
    const fill = {
      status: 404, count: 16, wait: 3, name: shownPart('bob'), names: shownPart('a or b'),
      path: shownPart('/tmp/x', SHOWN_LONG_MAX), folder: shownPart('/tmp', SHOWN_LONG_MAX),
    }
    expect(lineOf(L, 'all', fill)).toBe('404 16 3 "bob" a or b /tmp/x /tmp 16')
    expect(lineOf(L, 'all', {})).toBe('? ? ? "?" ? ? ? ?')
    expect(lineOf(L, 'all', { status: NaN, count: 1.5, wait: Infinity })).toBe('? ? ? "?" ? ? ? ?')
    expect(lineOf(L, 'none', { count: 3 })).toBe('No slot.')
    // A part's own text is never read as a slot: a name that says {path} stays those words.
    expect(lineOf({ n: '{name} {path}' }, 'n', { name: shownPart('{path}'), path: shownPart('/p') })).toBe('{path} /p')
  })

  it('a number slot takes only a whole number from 0 to the largest safe one, else ? (#5378)', () => {
    const L = { n: '{status} {count} {wait}' }
    expect(lineOf(L, 'n', { status: 0, count: Number.MAX_SAFE_INTEGER, wait: 1 })).toBe(`0 ${Number.MAX_SAFE_INTEGER} 1`)
    expect(lineOf(L, 'n', { status: -1, count: 2 ** 53, wait: -0.5 })).toBe('? ? ?')
    expect(fillOf({ status: -1, count: 2 ** 53, wait: 1e21 })).toEqual({})
    expect(fillOf({ status: 0, count: Number.MAX_SAFE_INTEGER, wait: 3 })).toEqual({ status: 0, count: Number.MAX_SAFE_INTEGER, wait: 3 })
  })

  it('a text slot is cleaned again as the line is filled: a value forced past the type brings no control or bidi character (#5378)', () => {
    // As a caller with an `any` would pass it: never made by shownPart.
    const forced = { name: 'ev‮il\x1b[2J', names: 'a⁦b', path: '/tmp/x y', folder: '/t​mp' } as any
    expect(lineOf({ n: '{name} {names} {path} {folder}' }, 'n', forced)).toBe('evil[2J ab /tmp/xy /tmp')
  })
})

describe('a code (#5366)', () => {
  it('only a listed code passes (#5366)', () => {
    const codes = new Set(['MACHINE_OFFLINE'])
    expect(knownCode(codes, 'MACHINE_OFFLINE', 'RELAY_CLOSED')).toBe('MACHINE_OFFLINE')
    for (const value of [OUTSIDE, 'machine_offline', '', 42, undefined, 'NOT_YOUR_MACHINE']) {
      expect(knownCode(codes, value, 'RELAY_CLOSED')).toBe('RELAY_CLOSED')
    }
  })

  it("a code passes by the log's own rule (#5366)", () => {
    expect(codeOf('TAB_FULL', 'REFUSED')).toBe('TAB_FULL')
    for (const value of [OUTSIDE, 'tab_full', 'A'.repeat(41), '', null, 7]) {
      expect(codeOf(value, 'REFUSED')).toBe('REFUSED')
    }
  })
})

describe('the areas (#5366)', () => {
  it("the backend's lines (#5366)", () => {
    expect(new BackendLine('answered', 502).message).toBe('Harness answered 502. Try again shortly.')
    expect(new BackendLine('answered', 502).name).toBe('BackendLine')
    const unreachable = new BackendLine('unreachable')
    expect(unreachable).toBeInstanceOf(KnownLine)
    expect(unreachable.message).toBe('Could not reach Harness. Check the connection and try again.')
    expect(shownLine(unreachable, FALLBACK)).toEqual({ line: unreachable.message, kind: 'unreachable' })
  })

  // The core never imports a known line: none is on its list, so architecture.spec.ts's walk fails on any core import
  // of one (cli/AGENTS.md, Protect the core).
  it('the core never loads a known line (#5366)', () => {
    const core = readFileSync(new URL('../architecture.coreFiles.txt', import.meta.url), 'utf8')
      .split('\n').map((line) => line.trim())
    expect(core).toContain('lib/log.ts')
    for (const file of ['lib/knownLine.ts', 'lib/backendLine.ts', 'lib/accountLine.ts', 'cable/deviceLine.ts']) {
      expect(core).not.toContain(file)
    }
  })
})
