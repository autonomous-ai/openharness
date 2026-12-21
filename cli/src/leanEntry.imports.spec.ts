/**
 * The lean entries refuse a start before the CLI loads. What they import statically runs before that refusal, and
 * anything it holds open (a timer, a handle) would keep a refused start from ending by itself (#5775, #5784). So each
 * lean entry's static imports are held to the list below; a new one is a reviewed change to this list.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = __dirname

const LEAN = ['./lib/connectWait.js', 'node:url', './config/localPath.js'] as const
const LEAN_CORE = ['./lib/connectWait.js', './harnessd/protocol.js', './config/localPath.js'] as const

describe('the lean entries load only their listed imports before the refusal', () => {
  it('names an import the list does not have', () => {
    const source = readFileSync(join(SRC, 'leanEntry.ts'), 'utf8')
    expect(() => heldTo('leanEntry.ts', LEAN, `${source}\nimport './extra.js'\n`)).toThrow('./extra.js')
  })

  it.each([
    ['leanEntry.ts', LEAN],
    ['leanCoreEntry.ts', LEAN_CORE],
  ] as const)('%s loads only its list', (file, expected) => {
    expect(() => heldTo(file, expected, readFileSync(join(SRC, file), 'utf8'))).not.toThrow()
  })
})
