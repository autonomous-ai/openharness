/**
 * One string setting of a YAML file an engine keeps, read from real files in a throwaway folder. A sandbox controls
 * such a file: whatever it puts there is read within the limit or not at all, and nothing is ever written.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Alias, isMap, Lexer, parseDocument } from 'yaml'
import { readYamlSetting } from './yamlSetting.js'

vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  return { ...real, open: vi.fn(real.open) }
})
// Counts the reader's own parses, and its look at each node.
vi.mock('yaml', async original => {
  const real = await original<typeof import('yaml')>()
  return { ...real, isMap: vi.fn(real.isMap), parseDocument: vi.fn(real.parseDocument) }
})

let dir: string, file: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'yaml-setting-')); file = join(dir, 'config.yaml') })
afterEach(() => { vi.mocked(open).mockReset(); rmSync(dir, { recursive: true, force: true }) })
const read = (text: string) => { writeFileSync(file, text); return readYamlSetting(file, 'display', 'interface', 1 << 20) }

it('reads one string setting as it is written', async () => {
  expect(await read('model: x\ndisplay:\n  interface: " TUI "\n  skin: dark\n')).toBe(' TUI ')
  expect(await read('display: {interface: cli}\n')).toBe('cli')
})

it('reads it as the engine\'s YAML reader does: an alias followed, a merge key applied, the last of two equal keys', async () => {
  expect(await read('base: &b {interface: tui}\ndisplay: *b\n')).toBe('tui')
  expect(await read('base: &b {interface: tui}\ndisplay:\n  <<: *b\n')).toBe('tui')
  expect(await read('display:\n  interface: cli\n  interface: tui\n')).toBe('tui')
})

// yaml refuses to expand a document that uses one anchor 100 times, and the setting was read from the whole file
// expanded: a TUI home whose config shared its provider settings among its models read as not TUI, and its hooks were
// taken out (#4896).
it('reads it from a config that uses one anchor many times, through a merge key too', async () => {
  const models = 'x-defaults: &defaults {timeout: 30}\nmodels:\n' + Array.from({ length: 120 }, (_, at) => `  m${at}: {<<: *defaults}\n`).join('')
  expect(await read(`${models}display:\n  interface: tui\n`)).toBe('tui')
  const uses = 'base: &b {interface: tui}\nuses:\n' + '  - *b\n'.repeat(120)
  expect(await read(`${uses}display:\n  <<: *b\n`)).toBe('tui')
  expect(await read(`${uses}display: *b\n`)).toBe('tui')
})

it('reads it as yaml does: its own key over a merged one, the first merge source over a later one', async () => {
  expect(await read('a: &a {interface: a}\nb: &b {interface: b}\ndisplay:\n  interface: own\n  <<: [*a, *b]\n')).toBe('own')
  expect(await read('a: &a {interface: a}\nb: &b {interface: b}\ndisplay:\n  <<: [*a, *b]\n')).toBe('a')
  expect(await read('a: &a {interface: a}\nb: &b {interface: b}\ndisplay:\n  <<: *a\n  <<: *b\n')).toBe('a')
  expect(await read('a: &x {interface: a}\nb: &x {interface: b}\ndisplay: *x\n')).toBe('b')
  expect(await read('display:\n  <<: 1\n  interface: tui\n')).toBeNull()
})

// Each mapping is searched once: 2^30 paths through the merges, read in linear time.
it('reads it through a billion laughs of merges without following an alias as yaml does', async () => {
  const levels = ['m0: &m0 {interface: tui}']
  for (let level = 1; level < 30; level++) levels.push(`m${level}: &m${level} {<<: [*m${level - 1}, *m${level - 1}]}`)
  const resolve = vi.spyOn(Alias.prototype, 'resolve')
  try {
    expect(await read(`${levels.join('\n')}\ndisplay: {<<: [*m29, *m29]}\n`)).toBe('tui')
    expect(await read(`${levels.join('\n').replace('interface: tui', 'skin: dark')}\ndisplay: {<<: [*m29, *m29]}\n`)).toBeNull()
    expect(resolve).not.toHaveBeenCalled()
  } finally { resolve.mockRestore() }
})

// A list of merge sources was read again for each mapping that merged it, in the check of every merge and along the
// setting's path: a config of 280 KB, a list of 20,000 sources merged by 20,000 mappings, held the daemon's thread 20 s.
it('reads a list of merge sources once, however many mappings merge it', async () => {
  const many = 300
  const text = `z: &z {skin: dark}\nall: &all [${Array(many).fill('*z').join(', ')}]\n`
    + Array.from({ length: many }, (_, at) => `m${at}: &m${at} {<<: *all}\n`).join('')
    + `last: &last {interface: tui}\neach: &each [${Array.from({ length: many }, (_, at) => `*m${at}`).join(', ')}, *last]\n`
    + 'display: {<<: *each}\n'
  vi.mocked(isMap).mockClear()
  expect(await read(text)).toBe('tui')
  expect(vi.mocked(isMap).mock.calls.length).toBeLessThan(text.length)
})

it.each(['', 'model: x\n', 'display: tui\n', 'display:\n  interface: [tui]\n', 'display:\n  interface: 1\n', 'display:\n  interface: tui\n  bad: [\n', '- display\n'])(
  'reads nothing from %j', async (text) => { expect(await read(text)).toBeNull() })

it('reads nothing from a file that is missing, a folder or over its limit, and reads one at its limit', async () => {
  expect(await readYamlSetting(join(dir, 'none.yaml'), 'display', 'interface', 1 << 20)).toBeNull()
  mkdirSync(join(dir, 'folder.yaml')); expect(await readYamlSetting(join(dir, 'folder.yaml'), 'display', 'interface', 1 << 20)).toBeNull()
  writeFileSync(file, 'display:\n  interface: tui\n' + '#'.repeat(64)); expect(await readYamlSetting(file, 'display', 'interface', 64)).toBeNull()
  expect(await readYamlSetting(file, 'display', 'interface', statSync(file).size)).toBe('tui')
})

// Parsed whole, a file of 1 MiB held the daemon's thread over a second at each read, where the hooks' own reads of the
// same file hold one past the token limit before parsing it (#4896).
it('reads nothing from a file past the YAML token limit, and does not parse it', async () => {
  const text = `display:\n  interface: tui\nbig: [${Array(Math.floor(((1 << 20) - 64) / 3)).fill('1').join(', ')}]\n`
  vi.mocked(parseDocument).mockClear()
  expect(await read(text)).toBeNull()
  expect(parseDocument).not.toHaveBeenCalled()
})

// The hooks' own reads drop a leading byte order mark before counting: read with it, a TUI home at the limit read as
// not set, and its hooks, which their removal found within the limit, came out (#4896).
it('counts a file\'s tokens without its byte order mark, as the hooks\' own reads do', async () => {
  const limit = 256 * 1024
  const tokens = (text: string) => { let count = 0; for (const _token of new Lexer().lex(text)) count++; return count }
  let text = `display:\n  interface: tui\nbig: [${Array(Math.floor((limit - 32) / 4)).fill('1').join(', ')}]\n`
  while (tokens(text) < limit) text += '\n'
  expect(tokens(text)).toBe(limit)
  expect(await read(`\ufeff${text}`)).toBe('tui')
})

it('reads nothing from a file that grew past its limit while it was read', async () => {
  writeFileSync(file, 'display:\n  interface: tui\n')
  const realOpen = vi.mocked(open).getMockImplementation()!
  vi.mocked(open).mockImplementationOnce(async (path, flags) => {
    const handle = await realOpen(path, flags)
    const stat = handle.stat.bind(handle)
    handle.stat = (async () => { const info = await stat(); appendFileSync(file, '#'.repeat(64)); return info }) as typeof handle.stat
    return handle
  })
  expect(await readYamlSetting(file, 'display', 'interface', 64)).toBeNull()
})

it.skipIf(process.platform === 'win32')('reads nothing from a FIFO, and is not held up by one', async () => {
  execFileSync('mkfifo', [join(dir, 'fifo.yaml')])
  expect(await readYamlSetting(join(dir, 'fifo.yaml'), 'display', 'interface', 1 << 20)).toBeNull()
})

it('follows a symlink to a config, as the engine does', async () => {
  writeFileSync(join(dir, 'real.yaml'), 'display:\n  interface: tui\n'); symlinkSync(join(dir, 'real.yaml'), join(dir, 'link.yaml'))
  expect(await readYamlSetting(join(dir, 'link.yaml'), 'display', 'interface', 1 << 20)).toBe('tui')
})
