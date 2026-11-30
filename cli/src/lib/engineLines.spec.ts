import { describe, expect, it } from 'vitest'
import { commandWords, howLong, listed, notRecorded, stillBusy, stillWorking } from './engineLines.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 10, 30)
const ago = (ms: number) => ({ words: 'plugin add', began: NOW - ms })

describe.each([['codex', 'Codex'], ['claude', 'Claude Code']] as const)('what is said of %s', (engine, name) => {
  it('says what is still working, and asks for a minute, up to 10 minutes', () => {
    expect(stillWorking(engine, ago(0), NOW)).toBe(`${name} is still working (plugin add). Try again in a minute.`)
    expect(stillWorking(engine, ago(10 * MINUTE), NOW)).toBe(`${name} is still working (plugin add). Try again in a minute.`)
  })

  it('says how long it has been working, and the way out, over 10 minutes', () => {
    expect(stillWorking(engine, ago(10 * MINUTE + 1), NOW))
      .toBe(`${name} has been working (plugin add) for 10 minutes. If it does not end, restart this computer.`)
    expect(stillWorking(engine, ago(3 * HOUR), NOW))
      .toBe(`${name} has been working (plugin add) for 3 hours. If it does not end, restart this computer.`)
  })

  it('says it is busy, and asks for a minute, up to 10 minutes', () => {
    expect(stillBusy(engine, ago(0), NOW)).toBe(`${name} is still working. Try again in a minute.`)
    expect(stillBusy(engine, ago(10 * MINUTE), NOW)).toBe(`${name} is still working. Try again in a minute.`)
  })

  it('says how long it has been busy, and the way out, over 10 minutes', () => {
    expect(stillBusy(engine, ago(10 * MINUTE + 1), NOW))
      .toBe(`${name} has been busy for 10 minutes. If it does not end, restart this computer.`)
    expect(stillBusy(engine, ago(3 * HOUR), NOW))
      .toBe(`${name} has been busy for 3 hours. If it does not end, restart this computer.`)
  })

  it('says why it was not run', () => {
    expect(notRecorded(engine, 'ENOSPC')).toBe(`Harness could not write its data folder (ENOSPC), so it did not run ${name}.`)
  })
})

describe('the words of a command', () => {
  it.each([
    { args: ['plugin', 'add', 'harness-device@openharness', '--json'], words: 'plugin add' },
    { args: ['plugin', 'remove', 'harness-device@openharness'], words: 'plugin remove' },
    { args: ['plugin', 'list', '--json'], words: 'plugin list' },
    { args: ['plugin', 'install', 'harness-device@openharness', '--scope', 'user'], words: 'plugin install' },
    { args: ['plugin', 'uninstall', 'harness-device@openharness'], words: 'plugin uninstall' },
    { args: ['plugin', 'enable', 'harness-device@openharness'], words: 'plugin enable' },
    { args: ['plugin', 'disable', 'harness-device@openharness'], words: 'plugin disable' },
    { args: ['plugin', 'update', 'harness-device@openharness'], words: 'plugin update' },
    { args: ['plugin', 'marketplace', 'add', '/Users/x'], words: 'plugin marketplace add' },
    { args: ['plugin', 'marketplace', 'remove', 'openharness'], words: 'plugin marketplace remove' },
    { args: ['plugin', 'marketplace', 'list', '--json'], words: 'plugin marketplace list' },
    { args: ['plugin', 'marketplace', 'update', 'openharness'], words: 'plugin marketplace update' },
    { args: ['mcp', 'list'], words: 'mcp list' },
    { args: ['--version'], words: '--version' },
  ])('$args is $words', ({ args, words }) => {
    expect(commandWords(args)).toBe(words)
  })

  it.each([
    { args: [] as string[] },
    { args: ['/Users/x'] },
    { args: ['plugin'] },
    { args: ['plugin', '/Users/x'] },
    { args: ['plugin', 'marketplace', '/Users/x'] },
    { args: ['login', 'someone@example.com'] },
    { args: ['someone@example.com', 'plugin', 'add'] },
  ])('$args, not a known command, shows none of its arguments', ({ args }) => {
    expect(commandWords(args)).toBe('command')
  })
})

describe('how long', () => {
  it.each([
    { ms: -MINUTE, said: '1 minute' },
    { ms: 0, said: '1 minute' },
    { ms: 2 * MINUTE - 1, said: '1 minute' },
    { ms: 2 * MINUTE, said: '2 minutes' },
    { ms: HOUR - 1, said: '59 minutes' },
    { ms: HOUR, said: '1 hour' },
    { ms: 2 * HOUR - 1, said: '1 hour' },
    { ms: 2 * HOUR, said: '2 hours' },
    { ms: 2 * DAY - 1, said: '47 hours' },
    { ms: 2 * DAY, said: '2 days' },
    { ms: 3 * DAY - 1, said: '2 days' },
    { ms: 3 * DAY, said: '3 days' },
  ])('$ms ms is $said', ({ ms, said }) => {
    expect(howLong(ms)).toBe(said)
  })
})

describe('a running command in a status', () => {
  it('is its words, pid and whole minutes, at least one', () => {
    expect(listed({ ...ago(13 * MINUTE - 1), pid: 123 }, NOW)).toEqual({ command: 'plugin add', pid: 123, minutes: 12 })
    expect(listed({ ...ago(0), pid: null }, NOW)).toEqual({ command: 'plugin add', pid: null, minutes: 1 })
  })
})
