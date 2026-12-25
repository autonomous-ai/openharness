/**
 * The hook scripts carry their own copy of the rule (they are files of their own, run by the engines): each copy
 * refuses exactly what config/localPath.ts refuses, on the shared vectors, and the settings the hook refuses are
 * Harness's own (#5070).
 */
import { readFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { runInNewContext } from 'node:vm'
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


/**
 * The path is checked first: each function of the hook that touches a path an engine named, or a row or home gives, runs
 * the rule before any file call, so a path the rule refuses is never opened, statted or resolved, and reads as not there.
 * Each runs here from its text with Windows paths and stand-in file calls that record what they are handed.
 */
describe('the path is checked first', () => {
  const text = readFileSync(join(CLI_ROOT, 'hook', 'notify.mjs'), 'utf8')
  const functions = ['refusedPath', 'isWithin', 'existsPath', 'ownCodexRollout', 'validTranscriptPath', 'holdsPath', 'homeAnnounced',
    'isCodexSubagent'].map((name) => {
    const source = new RegExp(`^function ${name}\\(.*?^}`, 'ms').exec(text)?.[0]
    if (!source) throw new Error(`notify.mjs has no function ${name}`)
    return source
  }).join('\n')
  const spellings = [(tail: string) => `\\\\h\\s\\${tail}`, (tail: string) => `\\\\?\\UNC\\h\\s\\${tail}`,
    (tail: string) => `//h/s/${tail.replaceAll('\\', '/')}`]
  const refused = (path: string) => /^[\\/][\\/]|^[\\/]\?\?[\\/]/.test(path)

  /** The hook's functions over stand-in file calls: [calls] lists each path handed to one, as `<call> <path>`. */
  function load(codexHome?: string) {
    const calls: string[] = []
    const seen = <T>(name: string, answer: (path: string) => T) => (path: string) => { calls.push(`${name} ${path}`); return answer(path) }
    const realpathSync = Object.assign(seen('realpathSync', (path) => path), { native: seen('realpathSync.native', (path) => path) })
    const hook = runInNewContext(`${functions}; ({ existsPath, ownCodexRollout, validTranscriptPath, holdsPath, homeAnnounced, isCodexSubagent })`, {
      ...win32,
      process: { platform: 'win32', env: {} },
      Buffer, JSON,
      CODEX_META_MAX_BYTES: 64,
      constants: { O_RDONLY: 0, O_NONBLOCK: 0 },
      ownCodexHome: () => codexHome,
      adoptedHomes: () => [],
      statSync: seen('statSync', () => ({ isFile: () => true })),
      lstatSync: seen('lstatSync', () => ({ isSymbolicLink: () => true })),
      existsSync: seen('existsSync', () => true),
      openSync: seen('openSync', () => 3),
      fstatSync: () => ({ isFile: () => true }),
      readSync: () => 0,
      closeSync: () => {},
      realpathSync,
    }) as {
      existsPath: (file: string) => boolean
      ownCodexRollout: (path: string) => string
      validTranscriptPath: (engine: string, file: string, p: Record<string, string>, folder?: string) => boolean
      holdsPath: (root: string, path: string) => boolean
      homeAnnounced: (engine: string, row: Record<string, unknown>, pending: Record<string, unknown>, sessionId: string, transcriptPath: string,
        p: Record<string, string>) => unknown
      isCodexSubagent: (input: Record<string, unknown>, p: Record<string, string>) => boolean
    }
    return { hook, calls, refusedCalls: () => calls.filter((call) => refused(call.slice(call.indexOf(' ') + 1))) }
  }
  const p = { claudeProjectsDir: 'C:\\Users\\me\\.claude\\projects', codexSessionsDir: 'C:\\Users\\me\\.codex\\sessions', dataDir: 'C:\\Users\\me\\.harness\\cli\\data' }

  it.each(spellings.map((at) => [at('x.jsonl'), at]))('the path is checked first: existsPath, %s', (path) => {
    const { hook, calls, refusedCalls } = load()
    expect(hook.existsPath(path)).toBe(false)
    expect(refusedCalls()).toEqual([])
    expect(hook.existsPath('C:\\Users\\me\\x.jsonl')).toBe(true)
    expect(calls).toEqual(['statSync C:\\Users\\me\\x.jsonl'])
  })

  it.each(spellings.map((at) => [at('x.jsonl'), at]))('the path is checked first: ownCodexRollout, %s', (path) => {
    const { hook, calls, refusedCalls } = load('C:\\Users\\me\\.codex-work')
    expect(hook.ownCodexRollout(path)).toBe(path)
    expect(refusedCalls()).toEqual([])
    hook.ownCodexRollout('D:\\other\\x.jsonl')
    expect(calls).toContain('realpathSync.native D:\\other\\x.jsonl')
  })

  it.each(spellings.map((at) => [at('x.jsonl'), at] as const))('the path is checked first: validTranscriptPath, %s', (path, at) => {
    const { hook, calls, refusedCalls } = load()
    const local = 'C:\\Users\\me\\.claude\\projects\\-w\\a.jsonl'
    expect(hook.validTranscriptPath('claude', path, p)).toBe(false)
    expect(hook.validTranscriptPath('claude', local, p, at('.claude\\projects'))).toBe(false)
    expect(hook.validTranscriptPath('claude', local, { ...p, claudeProjectsDir: at('.claude\\projects') })).toBe(false)
    expect(refusedCalls()).toEqual([])
    expect(hook.validTranscriptPath('claude', local, p)).toBe(true)
    expect(calls).toContain(`realpathSync ${local}`)
  })

  it.each(spellings.map((at) => [at('x.jsonl'), at] as const))('the path is checked first: holdsPath, %s', (_path, at) => {
    const { hook, calls, refusedCalls } = load()
    expect(hook.holdsPath(p.claudeProjectsDir, at('a\\projects\\x.jsonl'))).toBe(false)
    expect(hook.holdsPath(at('.claude\\projects'), 'C:\\Users\\me\\.claude\\projects\\x.jsonl')).toBe(false)
    expect(refusedCalls()).toEqual([])
    hook.holdsPath(p.claudeProjectsDir, 'D:\\a\\projects\\x.jsonl')
    expect(calls).toContain('realpathSync.native D:\\a')
  })

  it.each(spellings.map((at) => [at('x.jsonl'), at] as const))('the path is checked first: homeAnnounced, %s', (_path, at) => {
    const { hook, calls, refusedCalls } = load()
    const announced = (home: string, transcriptPath: string) => hook.homeAnnounced('claude', { sessionId: 'sess', claudeHome: null, transcriptPath: null },
      { home, transcriptPath }, 'sess', transcriptPath, p)
    expect(announced(at('.claude'), at('.claude\\projects\\-w\\sess.jsonl'))).toBeUndefined()
    expect(refusedCalls()).toEqual([])
    announced('C:\\Users\\me\\.claude-work', 'C:\\Users\\me\\.claude-work\\projects\\-w\\sess.jsonl')
    expect(calls).toContain('existsSync C:\\Users\\me\\.claude-work\\projects\\-w\\sess.jsonl')
  })

  it.each(spellings.map((at) => [at('x.jsonl'), at]))('the path is checked first: isCodexSubagent, %s', (path) => {
    const { hook, calls, refusedCalls } = load()
    expect(hook.isCodexSubagent({ transcript_path: path }, p)).toBe(false)
    expect(refusedCalls()).toEqual([])
    const local = 'C:\\Users\\me\\.codex\\sessions\\2026\\a.jsonl'
    hook.isCodexSubagent({ transcript_path: local }, p)
    expect(calls).toContain(`openSync ${local}`)
  })
})
