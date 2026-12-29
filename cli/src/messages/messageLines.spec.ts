import { describe, expect, it } from 'vitest'
import { LocalPathRefused } from '../config/localPath.js'
import { askThePersonFirst } from '../lib/agentSettings.js'
import { codeOf, lineOf, shownPart, SHOWN_NAME_MAX } from '../lib/knownLine.js'
import { refusedLineText } from '../lib/localJsonLimit.js'
import { errorKind } from '../lib/log.js'
import { KEYS_LIST } from './keys.js'
import { codeOfKind, DELIVERY_CODES, deliveryKindOfCode, kindOfCode, MESSAGE_LINES, type MessageLineKind } from './messageLines.js'
import { LIMITS, MessageError, NAME_MAX } from './model.js'

describe('the messages lines (#5378)', () => {
  it('a code alone is told in its own slot-free line, any other in the general one (#5378)', () => {
    for (const kind of Object.keys(MESSAGE_LINES) as MessageLineKind[]) {
      const code = codeOfKind(kind)
      expect(codeOf(code, ''), kind).toBe(code)
      if (code === kind) expect(lineOf(MESSAGE_LINES, kind), kind).not.toMatch(/\{\w+\}/)
    }
    expect(kindOfCode('NOT_SHARED')).toBe('NOT_SHARED')
    for (const code of ['TOO_LONG', 'id_taken', 'ODD_CODE', 'OUTSIDE-WORDS-5378 <b>x</b>']) expect(kindOfCode(code)).toBe('REFUSED')
    expect(lineOf(MESSAGE_LINES, 'REFUSED')).toBe('That computer refused it.')
  })

  it('a delivery status\'s code is told only by the delivery codes\' lines, any other by none (#5446)', () => {
    // Every code the table knows, and outside words: only the delivery codes pick a line.
    const codes = new Set([...Object.keys(MESSAGE_LINES).map((k) => codeOfKind(k as MessageLineKind)), ...Object.keys(MESSAGE_LINES), 'ODD_CODE', '<b>x</b>'])
    for (const code of codes) expect(deliveryKindOfCode(code) !== undefined, code).toBe((DELIVERY_CODES as readonly string[]).includes(code))
    expect(deliveryKindOfCode('EXPIRED')).toBe('delivery_expired')
    expect(deliveryKindOfCode('FILE_EXPIRED')).toBe('delivery_expired')
  })

  it('the delivery codes are one closed list: each code a receiving computer writes has the sender\'s line, of that code (#5463)', () => {
    expect(DELIVERY_CODES.filter((code) => deliveryKindOfCode(code) === undefined)).toEqual([])
    expect(new Set(DELIVERY_CODES).size).toBe(DELIVERY_CODES.length)
    // Each line's own code is the delivery code it is told for, so a log of the line names that code; a file's EXPIRED
    // is a delivery's.
    for (const code of DELIVERY_CODES) expect(codeOfKind(deliveryKindOfCode(code)!), code).toBe(code === 'FILE_EXPIRED' ? 'EXPIRED' : code)
  })

  it('every slot a line names is one Fill fills (#5378)', () => {
    const names = Object.values(MESSAGE_LINES).flatMap((line) => [...line.matchAll(/\{([^}]*)\}/g)].map(([, n]) => n))
    expect(names.filter((n) => !['status', 'count', 'wait', 'name', 'names', 'path', 'folder'].includes(n!))).toEqual([])
  })

  it('each copy the table cannot spread says what its source says (#5378)', () => {
    const ask = (n: string, o: string) => askThePersonFirst(n, o)
    expect(MESSAGE_LINES.MESSAGES_OFF).toBe(`Agent Messages are off. ${ask('agent-messages', 'work on without messaging your teammates.')}`)
    expect(MESSAGE_LINES.messages_off_not_sent).toBe(`${MESSAGE_LINES.MESSAGES_OFF} Nothing was sent.`)
    expect(MESSAGE_LINES.TELL_OFF).toBe(`Agents may not give more work to harnesses they started yet. ${ask('agents-tell-agents', 'start a new harness with the whole task, or do the work yourself.')}`)
    expect(MESSAGE_LINES.REPLY_OFF).toBe(`Programs may not give more work to your harnesses yet. ${ask('programs-reply', 'start a new harness with the whole task.')}`)
    expect(MESSAGE_LINES.file_flag_off_computer).toBe(new LocalPathRefused('--file').message)
    expect(MESSAGE_LINES.text_file_flag_off_computer).toBe(new LocalPathRefused('--text-file').message)
    expect(MESSAGE_LINES.REQUEST_TOO_LARGE).toBe(refusedLineText(undefined))
    expect(MESSAGE_LINES.bad_key).toContain(KEYS_LIST)
    expect(MESSAGE_LINES.keys_usage).toContain(KEYS_LIST)
    // Six lines say "in 10 minutes" beside another number, and one slot holds a number: they say LIMITS.window here.
    expect(Object.values(MESSAGE_LINES).filter((l) => l.includes('in 10 minutes'))).toHaveLength(6)
    expect(LIMITS.window).toBe(10 * 60_000)
    expect(SHOWN_NAME_MAX).toBe(NAME_MAX)
  })

  it('a messages line keeps its code for the log, never its parts (#5378)', () => {
    const error = new MessageError('unknown_recipient', { name: shownPart('bob‮') })
    expect(error).toMatchObject({ code: 'UNKNOWN_RECIPIENT', kind: 'unknown_recipient', message: 'No harness named "bob" in your account. harness send lists them.' })
    expect(errorKind(error)).toBe('MessageError UNKNOWN_RECIPIENT')
    expect(new MessageError('REFUSED', { code: 'said <b>x</b>' }).code).toBe('REFUSED')
    expect(new MessageError('MACHINE_UNAVAILABLE', { code: 'NOT_PAIRED' }).code).toBe('NOT_PAIRED')
  })
})
