import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { BackendLine } from './backendLine.js'
import { codeOf, KnownLine, knownCode, lineOf, shownLine } from './knownLine.js'

// One long, odd outside message: a backend's words with markup and a stack trace (#5366).
const OUTSIDE = 'OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n'
  .repeat(30).slice(0, 2000)
const FALLBACK = 'It failed. Try again.'
const LINES = { a: 'A {status}.', b: 'B.' } as const

describe('a known line (#5366)', () => {
  it("a known line is its table's words, a status number at most (#5366)", () => {
    expect(lineOf(LINES, 'a', 418)).toBe('A 418.')
    expect(lineOf(LINES, 'a', NaN)).toBe('A ?.')
    expect(lineOf(LINES, 'b', 500)).toBe('B.')
    const known = new KnownLine(LINES, 'a', 502)
    expect(known).toBeInstanceOf(Error)
    expect(known.name).toBe('KnownLine')
    expect(known.kind).toBe('a')
    expect(known.message).toBe('A 502.')
    expect(shownLine(known, FALLBACK)).toEqual({ line: 'A 502.', kind: 'a' })
  })

  it('a known line keeps its words: no assignment, Object.assign or field rewrites its message after super (#5378)', () => {
    const known = new KnownLine(LINES, 'a', 502)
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
