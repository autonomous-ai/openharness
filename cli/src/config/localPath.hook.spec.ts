/**
 * The hook scripts carry their own copy of the rule (they are files of their own, run by the engines): each copy
 * refuses exactly what config/localPath.ts refuses, on the shared vectors, and the settings the hook refuses are
 * Harness's own (#5070).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HARNESS_PATH_SETTINGS, plainPath, refusedPath } from './localPath.js'

const CLI_ROOT = join(import.meta.dirname, '..', '..')
const vectors = JSON.parse(readFileSync(join(import.meta.dirname, '__fixtures__', 'local-path-vectors.json'), 'utf8')) as { refused: string[]; taken: string[] }
const plainVectors = JSON.parse(readFileSync(join(import.meta.dirname, '__fixtures__', 'plain-path-vectors.json'), 'utf8')) as { plain: [string, string][]; kept: string[] }

/** The function [name] of [file], as its text, made callable. */
function copyIn(file: string, name: string): (value: unknown, platform: NodeJS.Platform) => unknown {
  const text = readFileSync(join(CLI_ROOT, 'hook', file), 'utf8')
  const source = new RegExp(`^function ${name}\\(.*?^}`, 'ms').exec(text)?.[0]
  if (!source) throw new Error(`${file} has no function ${name}`)
  return new Function(`${source}; return ${name}`)() as (value: unknown, platform: NodeJS.Platform) => unknown
}

describe.each(['notify.mjs', 'statusline.mjs'])('the hook\'s copy of the rule in %s', (file) => {
  const copy = copyIn(file, 'refusedPath')
  it('refuses what config/localPath.ts refuses on Windows, and nothing elsewhere', () => {
    for (const value of [...vectors.refused, ...vectors.taken]) {
      expect(copy(value, 'win32'), value).toBe(refusedPath(value, 'win32'))
      expect(copy(value, 'linux'), value).toBe(false)
    }
    expect(copy(undefined, 'win32')).toBe(false)
  })
})

describe("the hook's copy of plainPath", () => {
  const copy = copyIn('notify.mjs', 'plainPath')
  it('gives what config/localPath.ts gives on Windows, and every value as written elsewhere', () => {
    for (const value of [...plainVectors.plain.map(([written]) => written), ...plainVectors.kept]) {
      expect(copy(value, 'win32'), value).toBe(plainPath(value, 'win32'))
      expect(copy(value, 'linux'), value).toBe(value)
    }
    expect(copy(undefined, 'win32')).toBe(undefined)
    expect(copy(7, 'win32')).toBe(7)
  })

  it('makes the transcript path plain once, right after the parse and before anything reads it', () => {
    const main = /^async function main\(\) \{.*?^}/ms.exec(readFileSync(join(CLI_ROOT, 'hook', 'notify.mjs'), 'utf8'))?.[0] ?? ''
    const lines = main.split('\n')
    const parse = lines.findIndex((line) => line.includes('input = JSON.parse(raw)'))
    const plain = lines.findIndex((line) => line.includes('plainPath('))
    expect(parse).toBeGreaterThan(0)
    expect(plain).toBeGreaterThan(parse)
    expect(lines.filter((line) => line.includes('plainPath('))).toHaveLength(1)
    expect(lines[plain]).toContain("'transcript_path'")
    expect(lines[plain]).toContain("'transcriptPath'")
    expect(plain).toBeLessThan(lines.findIndex((line) => line.includes('ownCodexRollout(')))
    expect(lines.findIndex((line, i) => i !== plain && /transcript_?[pP]ath/.test(line))).toBeGreaterThan(plain)
  })
})

describe('the settings the hook refuses', () => {
  it('are each a Harness path setting', () => {
    const text = readFileSync(join(CLI_ROOT, 'hook', 'notify.mjs'), 'utf8')
    const list = /^const PATH_SETTINGS = \[([^\]]*)\]/m.exec(text)?.[1] ?? ''
    const names = [...list.matchAll(/'([A-Z_]+)'/g)].map(([, name]) => name)
    expect(names.length).toBeGreaterThan(10)
    expect(names.filter((name) => !(name in HARNESS_PATH_SETTINGS))).toEqual([])
  })
})

describe('the hook\'s gate', () => {
  const text = readFileSync(join(CLI_ROOT, 'hook', 'notify.mjs'), 'utf8')
  const part = (pattern: RegExp) => pattern.exec(text)?.[0] ?? ''
  const source = [/^function refusedPath\(.*?^}/ms, /^const PATH_FLAGS = \[.*?\]/ms, /^const PATH_SETTINGS = \[.*?\]/ms,
    /^function offComputer\(.*?^}/ms, /^function argValue\(.*?^}/ms].map(part).join('\n')
  const offComputer = (argv: string[], env: Record<string, string>) =>
    (new Function('process', `${source}; return offComputer()`))({ platform: 'win32', argv: ['node', 'notify.mjs', ...argv], env }) as boolean

  it('stops the hook on Windows for a folder flag or a Harness setting off this computer, before anything else', () => {
    expect(offComputer(['--port', '18473', '--data-dir', 'C:\\Users\\a\\.harness\\cli\\data'], { CODEX_HOME: 'C:\\Users\\a\\.codex' })).toBe(false)
    expect(offComputer(['--data-dir', '\\\\127.0.0.1\\x'], {})).toBe(true)
    expect(offComputer(['--codex-home', '//127.0.0.1/x'], {})).toBe(true)
    expect(offComputer([], { ADAPTER_DATA_DIR: '\\\\?\\UNC\\h\\s' })).toBe(true)
    expect(offComputer([], { CLAUDE_PATH: 'C:claude.exe' })).toBe(true)
    expect(offComputer([], { CLAUDE_PATH: 'claude' })).toBe(false)
    expect(/^async function main\(\) \{\n {2}if \(offComputer\(\)\) return\n/m.test(text)).toBe(true)
  })

  it('in the status line: it records nothing in a folder off this computer, and runs no shell off it', () => {
    const line = readFileSync(join(CLI_ROOT, 'hook', 'statusline.mjs'), 'utf8')
    const record = line.indexOf('try { record(input, data) }')
    expect(line.lastIndexOf('if (!refusedPath(data) && !refusedPath(process.env.CLAUDE_CONFIG_DIR?.trim())) {', record)).toBeGreaterThan(0)
    // The person's own line still runs when only the record's folder is off this computer; a shell off it never does.
    expect(line.indexOf('if (!command || refusedPath(bash)) return')).toBeLessThan(line.indexOf('spawn('))
    expect(line.indexOf('if (!command || refusedPath(bash)) return')).toBeGreaterThan(record)
  })
})

