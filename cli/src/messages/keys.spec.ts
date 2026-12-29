import { describe, expect, it } from 'vitest'
import { LONG_ANSWERS, MESSAGES_REQUESTS } from '../core/api.js'
import { createServiceLinks } from '../core/serviceLinks.js'
import { SHOWN_NAME_MAX } from '../lib/knownLine.js'
import { terminalLogicalKey } from '../lib/terminalBackendCoordinator.js'
import {
  checkKeys, KEY_NAMES, KEYS_KIND, KEYS_TIMES, KeyRate, keysError, keysLabel, keysLogLine, keysMessage, keysRefusal, parseKeyPress,
  parseKeysEntry, terminalKey, type KeysCode,
} from './keys.js'
import { codeOfKind } from './messageLines.js'
import { NOT_FROM_ASKER, parseMessage } from './model.js'

/* The keys `harness keys` sends, its limits and its words (docs/plans/2026-12-08-leader-sends-keys-design.md). */

const LIST = 'Enter, Esc, Up, Down, Left, Right, Tab, 0-9'

describe('checkKeys', () => {
  it('takes the listed keys in any case and names them as listed', () => {
    expect(checkKeys(['enter', 'ESC', 'tAb', '2'])).toEqual({ keys: ['Enter', 'Esc', 'Tab', '2'] })
    expect(checkKeys(['ENTERR'])).toEqual({ code: 'BAD_KEY', key: 'ENTERR' })
  })

  it('refuses a key not listed, naming it', () => {
    expect(checkKeys(['Enter', 'Space'])).toEqual({ code: 'BAD_KEY', key: 'Space' })
    expect(keysRefusal('BAD_KEY', { key: 'Space' })).toBe(`Space is not a key harness keys sends: ${LIST}.`)
  })

  it('C-c is no key harness keys sends', () => {
    expect(checkKeys(['C-c'])).toEqual({ code: 'BAD_KEY', key: 'C-c' })
    expect(checkKeys(['Esc', 'c-C'])).toEqual({ code: 'BAD_KEY', key: 'c-C' })
    expect(KEY_NAMES).not.toContain('C-c')
    expect(keysRefusal('BAD_KEY', { key: 'C-c' })).toBe('C-c is not a key harness keys sends: Enter, Esc, Up, Down, Left, Right, Tab, 0-9.')
  })

  it('one digit, at most 16, at least one', () => {
    expect(checkKeys(['1', '2'])).toEqual({ code: 'ONE_DIGIT' })
    expect(checkKeys(Array(17).fill('Down'))).toEqual({ code: 'TOO_MANY_KEYS' })
    expect(checkKeys(Array(16).fill('Down'))).toEqual({ keys: Array(16).fill('Down') })
    expect(checkKeys([])).toEqual({ code: 'USAGE' })
    expect(checkKeys('Enter')).toEqual({ code: 'USAGE' })
    expect(checkKeys([7])).toEqual({ code: 'USAGE' })
  })
})

describe('terminalKey', () => {
  it('every listed key is a key the core\'s door takes', () => {
    for (const key of KEY_NAMES) expect(terminalLogicalKey(terminalKey(key)), key).not.toBeNull()
    expect(terminalKey('Esc')).toBe('Escape')
  })
})

describe('keysRefusal', () => {
  it('the spec\'s words, and the new ones', () => {
    const name = 'api'
    const words: Array<[KeysCode, { key?: string; retryIn?: number; computer?: string }, string]> = [
      ['USAGE', {}, 'harness keys <name> <key> [<key>...]'],
      ['BAD_KEY', { key: 'Space' }, `Space is not a key harness keys sends: ${LIST}.`],
      ['ONE_DIGIT', {}, 'One digit per command.'],
      ['TOO_MANY_KEYS', {}, 'At most 16 keys.'],
      ['RATE_LIMITED', { retryIn: 50 }, '60 keys a minute: try again in 50 s.'],
      ['NOT_IN_ACCOUNT', {}, 'Only a harness in your account\'s tabs presses keys.'],
      ['UNKNOWN_RECIPIENT', {}, 'No harness named "api" in your account. harness send lists them.'],
      ['OTHER_ACCOUNT', {}, 'api is another account\'s.'],
      ['THEIR_TAB', {}, 'api is in another account\'s tab, not yours.'],
      ['NOT_YOURS', {}, 'That request did not come from the computer it names.'],
      ['TOO_OLD', { computer: 'laptop' }, 'Update Harness on laptop.'],
      ['CHANGED', {}, 'api changed, ask again.'],
      ['OFFLINE', {}, 'api\'s computer is offline.'],
      ['UNCONFIRMED', {}, 'api may have taken the keys: read it with harness show before pressing again.'],
      ['NOT_RUNNING', {}, 'api is not running.'],
      // One copy, here or on another computer: a key named after others went in would invite pressing them again.
      ['KEY_NOT_TAKEN', { key: 'Up' }, 'api\'s terminal did not take the keys.'],
      ['KEY_NOT_TAKEN', {}, 'api\'s terminal did not take the keys.'],
      ['PANE_BUSY', {}, 'api\'s pane is busy: try again.'],
      ['TEAMMATE_OFF', {}, 'Agent Messages are off on api\'s computer.'],
      ['DIRECTORY_UNAVAILABLE', {}, 'Harness could not read who is in which tab. Try again in a moment.'],
    ]
    for (const [code, said, text] of words) expect(keysRefusal(code, { name, computer: 'laptop', ...said }), code).toBe(text)
  })

  it('a code that may be TOO_OLD comes with the computer to update, as its type says', () => {
    const maybe = 'TOO_OLD' as KeysCode
    expect(keysRefusal(maybe, { name: 'api', computer: 'laptop' })).toBe('Update Harness on laptop.')
    // Never called: `npm run typecheck` fails unless each line fails to compile.
    void (() => [
      // @ts-expect-error "Update Harness on undefined." names no computer.
      keysRefusal('TOO_OLD', { name: 'api' }),
      // @ts-expect-error nor may a code that could be TOO_OLD leave it out.
      keysRefusal(maybe, { name: 'api' }),
    ])
  })

  it('each refusal\'s line across the account (docs/plans/2026-12-10-account-agent-messages-design.md, section 10)', () => {
    expect(keysRefusal('NOT_IN_ACCOUNT', {})).toBe('Only a harness in your account\'s tabs presses keys.')
    expect(keysRefusal('OTHER_ACCOUNT', { name: 'bob/web-b0b0' })).toBe('bob/web-b0b0 is another account\'s.')
    // The very line `tell`, `started` and `handed` refuse with: one rule, one line.
    expect(keysRefusal('NOT_YOURS', { name: 'api-1a2b' })).toBe(NOT_FROM_ASKER)
    expect(NOT_FROM_ASKER).toBe('That request did not come from the computer it names.')
    expect(keysRefusal('TOO_OLD', { name: 'api-1a2b', computer: 'laptop' })).toBe('Update Harness on laptop.')
    expect(keysRefusal('UNKNOWN_RECIPIENT', { name: 'x' })).toBe('No harness named "x" in your account. harness send lists them.')
  })
})

describe('the keys lines (#5378)', () => {
  it('each key code is told in its table line, its code kept (#5378)', () => {
    for (const code of Object.keys(KEYS_KIND) as KeysCode[]) {
      expect(codeOfKind(KEYS_KIND[code]), code).toBe(code)
      expect(keysError(code, { name: 'api', computer: 'laptop' }), code)
        .toMatchObject({ code, kind: KEYS_KIND[code], message: keysRefusal(code, { name: 'api', computer: 'laptop' }) })
    }
  })

  it('a teammate\'s name reaches a keys line without a bidi override, and cut at 200 (#5378)', () => {
    expect(keysRefusal('OFFLINE', { name: 'pi\u202exel' })).toBe('pixel\'s computer is offline.')
    expect(keysRefusal('OFFLINE', { name: 'x'.repeat(300) })).toBe(`${'x'.repeat(SHOWN_NAME_MAX - 1)}…'s computer is offline.`)
    expect(keysRefusal('TOO_OLD', { computer: 'lap\u202etop' })).toBe('Update Harness on laptop.')
    expect(keysRefusal('BAD_KEY', { key: '\u001b[2JSpace' })).toBe(`[2JSpace is not a key harness keys sends: ${LIST}.`)
    // A key that cleans to nothing is named as none was.
    expect(keysRefusal('BAD_KEY', { key: '\u202e' })).toBe(`That is not a key harness keys sends: ${LIST}.`)
    expect(keysRefusal('OFFLINE', {})).toBe('the teammate\'s computer is offline.')
  })

  it('the rate\'s numbers come from KEYS_LIMITS and the wait (#5378)', () => {
    expect(keysRefusal('RATE_LIMITED', { retryIn: 23 })).toBe('60 keys a minute: try again in 23 s.')
    expect(keysRefusal('RATE_LIMITED', {})).toBe('60 keys a minute: try again in 60 s.')
  })
})

describe('KEYS_TIMES', () => {
  it('each side answers before the one that asked it gives up', () => {
    // The teammate's computer has its door's answer by press + door, inside the sender's ask, with the relay's way
    // there and back to spare.
    expect(KEYS_TIMES.press + KEYS_TIMES.door).toBeLessThan(KEYS_TIMES.ask)
    // The sender's computer leaves the names and the tabs some of its own time, and the command line waits past it.
    expect(KEYS_TIMES.send).toBeGreaterThan(KEYS_TIMES.ask)
    expect(KEYS_TIMES.wait).toBeGreaterThan(KEYS_TIMES.send)
  })

  it('the sender\'s computer answers before its daemon stops waiting for Agent Messages', () => {
    // The daemon routes `harness keys` to Agent Messages as every `agent_messages` request, with the waits core/main.ts
    // gives its service links. Past that wait the command line hears SERVICE_UNAVAILABLE, which says retry, while the
    // keys may still be pressed.
    const token = 'a'.repeat(48)
    const waits: number[] = []
    const links = createServiceLinks({ token, owned: { messages: [...MESSAGES_REQUESTS] }, waits: LONG_ANSWERS, answer: () => ({}),
      setTimer: (_run, ms) => { waits.push(ms); return 0 }, clearTimer: () => {}, log: () => {} })
    links.accept('messages', token, { sendFrame: () => true }, () => {})
    links.route('agent_messages', { action: 'keys' }, { local: true, owner: true }, () => {})
    expect(waits).toHaveLength(1)
    expect(KEYS_TIMES.send).toBeLessThan(waits[0]!)
  })
})

describe('KeyRate', () => {
  it('60 keys a minute per sender, with the seconds to wait', () => {
    const rate = new KeyRate()
    const t0 = 1_000_000
    rate.take('lead', 48, t0)
    expect(rate.wait('lead', 16, t0 + 10_000)).toBe(50)
    expect(rate.wait('lead', 12, t0 + 10_000)).toBe(0)
    expect(rate.wait('api', 16, t0 + 10_000)).toBe(0)
    expect(rate.wait('lead', 16, t0 + 60_000)).toBe(0)
  })

  it('waits only for the keys that must leave the minute', () => {
    const rate = new KeyRate()
    const t0 = 1_000_000
    rate.take('lead', 16, t0)
    rate.take('lead', 16, t0 + 20_000)
    rate.take('lead', 16, t0 + 40_000)
    expect(rate.wait('lead', 16, t0 + 45_000)).toBe(15)
    expect(rate.wait('lead', 12, t0 + 45_000)).toBe(0)
  })
})

describe('labels and logs', () => {
  it('labels and logs carry key names and counts only', () => {
    expect(keysLabel(['2', 'Enter'])).toBe('keys: 2 Enter')
    expect(keysLogLine('sent', ['2', 'Enter'], 'ok')).toBe('[agent-keys] 2 keys (digit, Enter) · sent')
    expect(keysLogLine('pressed', ['Down', 'Down', 'Enter'], 'ok'))
      .toBe('[agent-keys] 3 keys (Down, Enter) · pressed')
    expect(keysLogLine('sent', ['Esc'], 'NOT_IN_ACCOUNT')).toBe('[agent-keys] 1 key (Esc) · not sent · NOT_IN_ACCOUNT')
  })
})

describe('parseKeyPress', () => {
  const good = {
    id: 'm0abc123',
    from: { machineId: 'm1', agentId: 'lead', name: 'lead', engine: 'claude', machine: 'studio' },
    to: { machineId: 'm1', agentId: 'api', name: 'api' },
    keys: ['2', 'Enter'],
    engine: 'codex',
  }

  it('parses a press request field by field', () => {
    expect(parseKeyPress(good)).toEqual(good)
    const { engine: _engine, ...unnamed } = good
    expect(parseKeyPress(unnamed)).toEqual(unnamed)
    expect(parseKeyPress({ ...good, keys: ['enter'] })?.keys).toEqual(['Enter'])
    expect(parseKeyPress({ ...good, to: { ...good.to, agentId: 'a'.repeat(161) } })).toBeNull()
    const { engine: _fromEngine, ...noEngine } = good.from
    expect(parseKeyPress({ ...good, from: noEngine })).toBeNull()
    expect(parseKeyPress({ ...good, id: 'not-an-id' })).toBeNull()
    expect(parseKeyPress({ ...good, keys: ['1', '2'] })).toBeNull()
    expect(parseKeyPress({ ...good, keys: ['Space'] })).toBeNull()
    // C-c is no press request, whoever sends it.
    expect(parseKeyPress({ ...good, keys: ['C-c'] })).toBeNull()
    expect(parseKeyPress({ ...good, engine: 'e'.repeat(41) })).toBeNull()
    expect(parseKeyPress({ ...good, to: [good.to] })).toBeNull()
  })
})

describe('a key command\'s entry in the tab\'s history (docs/plans/2026-12-08-leader-sends-keys-design.md)', () => {
  const lead = { machineId: 'm1', agentId: 'lead', name: 'lead', engine: 'claude', machine: 'studio' }
  const api = { machineId: 'm1', agentId: 'api', name: 'api' }
  const entry = { id: 'm0000001', tabId: 'app', from: lead, to: [api], keys: ['2', 'Enter'], at: 5, text: '' }

  it('reads a key command\'s entry', () => {
    expect(parseKeysEntry(entry)).toEqual({ id: 'm0000001', tabId: 'app', from: lead, to: [api], text: '', at: 5, keys: ['2', 'Enter'] })
    // One teammate a command, and only keys harness keys sends, as many as it sends.
    expect(parseKeysEntry({ ...entry, to: [api, { ...api, agentId: 'web', name: 'web' }] })).toBeNull()
    expect(parseKeysEntry({ ...entry, keys: undefined })).toBeNull()
    expect(parseKeysEntry({ ...entry, keys: Array(17).fill('Down') })).toBeNull()
    expect(parseKeysEntry({ ...entry, keys: ['Space'] })).toBeNull()
    expect(parseKeysEntry({ ...entry, from: { ...lead, engine: undefined } })).toBeNull()
    expect(parseKeysEntry(null)).toBeNull()
    // Never a message to deliver.
    expect(parseMessage(entry)).toBeNull()
  })

  it('a C-c entry already in the log still reads', () => {
    // Sent before C-c was taken out of the list: the history keeps it, though no command presses it now.
    const before = { ...entry, keys: ['Esc', 'C-c'] }
    expect(parseKeysEntry(before)).toEqual({ id: 'm0000001', tabId: 'app', from: lead, to: [api], text: '', at: 5, keys: ['Esc', 'C-c'] })
    expect(parseKeysEntry({ ...entry, keys: ['Space'] })).toBeNull()
  })

  it('is written as it is read back', () => {
    const written = keysMessage({ id: 'm0000001', tabId: 'app', from: lead, to: api, keys: ['2', 'Enter'], at: 5 })
    expect(written).toEqual({ id: 'm0000001', tabId: 'app', from: lead, to: [api], text: '', at: 5, keys: ['2', 'Enter'] })
    expect(parseKeysEntry(JSON.parse(JSON.stringify(written)))).toEqual(written)
    // The tabs it is logged under go beside the message, to the store (store.ts `record`), never in it.
    const under = keysMessage({ id: 'm0000001', tabId: 'app', from: lead, to: api, keys: ['2', 'Enter'], at: 5,
      tabs: [{ tabId: 'app' }, { tabId: 'web', other: { way: 'to', tabIds: ['app'] } }] })
    expect(under).toEqual(written)
  })
})
