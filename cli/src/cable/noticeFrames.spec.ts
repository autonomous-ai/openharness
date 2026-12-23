import { describe, expect, it } from 'vitest'
import type { Asker } from '../core/api.js'
import { CableType, encodeCableFrame } from './cableFrame.js'
import { menuCard, MENU_LINES } from './limitMenu.js'
import { Needs, NeedsDial } from './needs.js'
import {
  noticeSender, parseNoticeAnswer, parseNoticeAnswerOutcome, parseNoticeClose, parseNoticePost, parseNoticePostAnswer,
  parseNoticeSyncAnswer, parseRowCard, type NoticeRowCard,
} from './noticeFrames.js'
import { RemoteNotices } from './remoteNotices.js'

const B = 'machine-b'
const SELF = 'machine-self'
const AGENT = '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c'
const ID = '0a1b2c3d'
/** [n] distinct card ids. */
const ids = (n: number): string[] => Array.from({ length: n }, (_, k) => k.toString(16).padStart(8, '0'))
/** [n] distinct row ids, of a wait. */
const rowIds = (n: number): string[] => ids(n).map((id) => `w${id}`)
/** A linked computer's quota row as its post carries it (#5683): Reply goes to its agent. */
const ROW = { id: 'u0a1b2c3d', kind: 'quota', line: 'Usage limit · resets 3:50pm', where: 'Harness', act: 'v', sound: true,
  agent: { id: AGENT, name: 'api', engine: 'claude', pane: true } }
// U+1EA1 is three bytes the round dial draws; U+1F642 is four it does not, cleaned to one `?`.
const VI = 'ạ'
const EMOJI = '🙂'

/** A row of a kind a later CLI made, its other fields that CLI's own. */
const LATER = { id: 'x0a1b2c3d', kind: 'later', line: 7, act: 'z', more: { deep: true } }

const MALFORMED = { refused: 'malformed' }
const MISMATCH = { refused: 'mismatch' }

describe('noticeSender', () => {
  const own: Asker = { local: false, owner: true, accountOwner: true, machine: { machineId: B, label: 'B' } }
  const on = (machineId: string): Asker => ({ ...own, machine: { machineId, label: null } })
  // This computer is in its own list but never pinned, so a check of the pin before `self` would answer `unpinned`.
  const check = {
    self: SELF,
    listed: (machineId: string) => [B, 'machine-c', SELF].includes(machineId),
    linked: (machineId: string) => machineId === B,
  }

  it.each<{ name: string; asker: Asker; want: unknown }>([
    { name: 'accepts a linked machine of the account', asker: own, want: { machineId: B } },
    { name: 'refuses a process on this computer', asker: { ...own, local: true }, want: { refused: 'local' } },
    { name: 'refuses a guest', asker: { local: false, owner: false, accountOwner: false, guest: 'acct-2', machine: { machineId: B, label: null } },
      want: { refused: 'guest' } },
    { name: 'refuses a device of the account', asker: { local: false, owner: false, accountOwner: false }, want: { refused: 'not_owner' } },
    { name: 'refuses a device even over a linked machine\'s link', asker: { ...own, owner: false, accountOwner: false }, want: { refused: 'not_owner' } },
    { name: 'refuses a verified share, owner but not of the account', asker: { local: false, owner: true, machine: { machineId: B, label: null } },
      want: { refused: 'not_owner' } },
    { name: 'refuses the account with no machine', asker: { local: false, owner: true, accountOwner: true }, want: { refused: 'no_machine' } },
    { name: 'refuses a machine with an empty id', asker: on(''), want: { refused: 'no_machine' } },
    { name: 'refuses this computer', asker: on(SELF), want: { refused: 'self' } },
    { name: 'refuses a machine not in the list', asker: on('machine-x'), want: { refused: 'unlisted' } },
    { name: 'refuses a listed machine with no pin', asker: on('machine-c'), want: { refused: 'unpinned' } },
  ])('$name', ({ asker, want }) => {
    expect(noticeSender(asker, check)).toEqual(want)
  })
})

describe('parseRowCard', () => {
  const DAY = 86_400_000
  // The usage-limit menu's choices as the devices make them, its reset a month off: the longest label they write.
  const { opts } = menuCard({ labels: { stop: 'Stop', wait: 'Wait' }, others: ['Upgrade your plan'], resets: 31 * DAY }, 0,
    { h24: false, offsetMin: () => 0 })
  const MENU = { ...ROW, id: 'q0a1b2c3d', kind: 'menu', act: 'm', opts, pick: true, replaces: 'u0a1b2c3d' }
  const row = (over: Record<string, unknown>) => ({ ...ROW, ...over })
  const menu = (over: Record<string, unknown>) => ({ ...MENU, ...over })
  const labelled = (label: unknown) => menu({ opts: [{ key: 'stop', label }] })

  it.each<{ name: string; value: unknown; want: unknown }>([
    { name: 'reads a quota row', value: ROW, want: ROW },
    { name: 'reads a quota row the menu stands for', value: row({ pick: false }), want: row({ pick: false }) },
    { name: 'reads a quota row with no Reply', value: row({ act: '' }), want: row({ act: '' }) },
    { name: 'reads the menu', value: MENU, want: MENU },
    { name: 'reads the menu with no quota row', value: menu({ replaces: undefined, pick: undefined }),
      want: menu({ replaces: undefined, pick: undefined }) },
    { name: 'reads a menu of one choice', value: labelled('Stop and wait'), want: labelled('Stop and wait') },
    { name: 'reads a label of 41 bytes', value: labelled(`${VI.repeat(13)}ab`), want: labelled(`${VI.repeat(13)}ab`) },
    { name: 'reads a wait', value: row({ id: 'w0a1b2c3d', kind: 'wait', act: '' }), want: row({ id: 'w0a1b2c3d', kind: 'wait', act: '' }) },
    { name: 'reads a pane question', value: row({ id: 'q0a1b2c3d', kind: 'question', act: '' }),
      want: row({ id: 'q0a1b2c3d', kind: 'question', act: '' }) },
    { name: 'reads a dialog', value: row({ id: 'd0a1b2c3d', kind: 'dialog', act: '' }), want: row({ id: 'd0a1b2c3d', kind: 'dialog', act: '' }) },
    { name: 'reads a stopped turn', value: row({ id: 's0a1b2c3d', kind: 'stopped', act: '' }),
      want: row({ id: 's0a1b2c3d', kind: 'stopped', act: '' }) },
    { name: 'reads an empty place', value: row({ where: '' }), want: row({ where: '' }) },
    { name: 'reads a place of 23 bytes', value: row({ where: `${VI.repeat(7)}ab` }), want: row({ where: `${VI.repeat(7)}ab` }) },
    { name: 'reads a line of 239 bytes', value: row({ line: `${VI.repeat(79)}ab` }), want: row({ line: `${VI.repeat(79)}ab` }) },
    // Decision 3: the line crosses as the row holds it, and a host never cleans it again for the round dial.
    { name: 'keeps a line as the row holds it', value: row({ line: `Look ${EMOJI}` }), want: row({ line: `Look ${EMOJI}` }) },
    { name: 'ignores extra fields', value: { ...MENU, extra: 1, opts: opts.map((opt) => ({ ...opt, extra: 2 })) }, want: MENU },

    { name: 'refuses a row that is not an object', value: 'row', want: null },
    { name: 'refuses null', value: null, want: null },
    { name: 'refuses a list', value: [ROW], want: null },
    { name: 'refuses a card\'s id', value: row({ id: ID }), want: null },
    { name: 'refuses a q id on a quota row', value: row({ id: 'q0a1b2c3d' }), want: null },
    { name: 'refuses a u id on the menu', value: menu({ id: 'u0a1b2c3d' }), want: null },
    { name: 'refuses an id of another letter', value: row({ id: 'r0a1b2c3d' }), want: null },
    { name: 'refuses an id in capitals', value: row({ id: 'u0A1B2C3D' }), want: null },
    { name: 'refuses an id of ten', value: row({ id: 'u0a1b2c3d4' }), want: null },
    { name: 'refuses an id that is not text', value: row({ id: 7 }), want: null },
    { name: 'refuses an unknown kind', value: row({ kind: 'card' }), want: null },
    { name: 'refuses a row with no kind', value: row({ kind: undefined }), want: null },

    { name: 'refuses a Reply on a wait', value: row({ id: 'w0a1b2c3d', kind: 'wait' }), want: null },
    { name: 'refuses a Reply on a stopped turn', value: row({ id: 's0a1b2c3d', kind: 'stopped' }), want: null },
    { name: 'refuses Clarify on a quota row', value: row({ act: 'vc' }), want: null },
    { name: 'refuses the menu\'s pick on a quota row', value: row({ act: 'm' }), want: null },
    { name: 'refuses a menu with no pick of its own', value: menu({ act: '' }), want: null },
    { name: 'refuses a row with no act', value: row({ act: undefined }), want: null },
    { name: 'refuses a menu without opts', value: menu({ opts: undefined }), want: null },
    { name: 'refuses opts on a quota row', value: row({ opts }), want: null },
    { name: 'refuses opts on a pane question', value: row({ id: 'q0a1b2c3d', kind: 'question', act: '', opts }), want: null },
    { name: 'refuses a menu of no choice', value: menu({ opts: [] }), want: null },
    { name: 'refuses four opts', value: menu({ opts: [...opts, { key: 'stop', label: 'Stop' }] }), want: null },
    { name: 'refuses opts that are not a list', value: menu({ opts: opts[0] }), want: null },
    { name: 'refuses an opt that is not an object', value: menu({ opts: ['stop'] }), want: null },
    { name: 'refuses an unknown key', value: menu({ opts: [{ key: 'later', label: 'Later' }] }), want: null },
    { name: 'refuses one key twice', value: menu({ opts: [{ key: 'stop', label: 'Stop' }, { key: 'stop', label: 'Stop now' }] }), want: null },
    { name: 'refuses a label of 42 bytes', value: labelled(VI.repeat(14)), want: null },
    { name: 'refuses an empty label', value: labelled(''), want: null },
    { name: 'refuses a label not as the dial keeps it', value: labelled('Stop  and wait'), want: null },
    { name: 'refuses a label that is not text', value: labelled(7), want: null },

    { name: 'refuses a pick on a quota row', value: row({ pick: true }), want: null },
    { name: 'refuses no pick on the menu', value: menu({ pick: false }), want: null },
    { name: 'refuses a pick on a wait', value: row({ id: 'w0a1b2c3d', kind: 'wait', act: '', pick: false }), want: null },
    { name: 'refuses a pick that is not a boolean', value: menu({ pick: 'yes' }), want: null },
    { name: 'reads the times a row says, for this computer to say in its own clock', value: row({ times: [{ at: 1, said: '3:45 pm' }, { at: 2, said: 'Dec 20 03:45' }] }),
      want: row({ times: [{ at: 1, said: '3:45 pm' }, { at: 2, said: 'Dec 20 03:45' }] }) },
    ...[[], Array(3).fill({ at: 1, said: '3:45 pm' }), '3:45 pm', [null], [{ at: 1.5, said: '3:45 pm' }], [{ at: 9e15, said: '3:45 pm' }], [{ at: 1 }],
      [{ at: 1, said: 'hit its limit' }], [{ at: 1, said: '' }]].map((times) =>
      ({ name: `refuses the times ${JSON.stringify(times)}`, value: row({ times }), want: null })),
    { name: 'refuses replaces on a quota row', value: row({ replaces: 'u0a1b2c3e' }), want: null },
    { name: 'refuses replaces naming a row not a quota row', value: menu({ replaces: 'q0a1b2c3e' }), want: null },
    { name: 'refuses replaces that is not text', value: menu({ replaces: 7 }), want: null },

    { name: 'refuses an empty line', value: row({ line: '' }), want: null },
    { name: 'refuses a line of 240 bytes, never cut', value: row({ line: VI.repeat(80) }), want: null },
    { name: 'refuses a line not as the row holds it', value: row({ line: 'a  b' }), want: null },
    { name: 'refuses a line that is not text', value: row({ line: 42 }), want: null },
    { name: 'refuses a place of 24 bytes', value: row({ where: VI.repeat(8) }), want: null },
    { name: 'refuses a place not as the row holds it', value: row({ where: ' Harness' }), want: null },
    { name: 'refuses a row that names no place', value: row({ where: undefined }), want: null },
    { name: 'refuses a sound that is not a boolean', value: row({ sound: 1 }), want: null },
    { name: 'refuses a row with no agent', value: row({ agent: undefined }), want: null },
    { name: 'refuses an agent id that is not a UUID', value: row({ agent: { ...ROW.agent, id: 'agent-1' } }), want: null },
  ])('$name', ({ value, want }) => {
    expect(parseRowCard(value)).toEqual(want)
  })
})

// A dial host's whole `needs` frame is dropped past the cable's cap, its own rows with it.
describe("a dial host's frame of another computer's largest rows", () => {
  const WIDE = '"' // one byte of text, two of JSON: a field's widest (dialText.ts)
  const KEYS = ['stop', 'wait', 'upgrade'] as const
  const row = (line: string, over: Partial<NoticeRowCard>) => ({
    ...ROW, id: 'q0a1b2c3d', kind: 'question', act: '', line, where: WIDE.repeat(23), agent: { ...ROW.agent, name: WIDE.repeat(64) }, ...over,
  })
  const menu = (label: number) => (line: string) =>
    row(line, { kind: 'menu', act: 'm', pick: true, opts: KEYS.map((key) => ({ key, label: WIDE.repeat(label) })) })

  /** Eight of [card], posted to a dial host and written as its dial's frame. */
  function frameOf(card: object): Uint8Array {
    const rows = ids(8).map((id, n) => ({ ...card, id: `q${id}`, agent: { ...ROW.agent, name: WIDE.repeat(64), id: `${AGENT.slice(0, -1)}${n}` } }))
    const post = parseNoticePost({ kind: 'post', machineId: B, restored: false, cards: [], rows }, B)
    if (!('rows' in post)) throw new Error('the post was refused')
    let made = 0
    const remote = new RemoteNotices({
      now: () => 1, clock: () => 1, hex8: () => (++made).toString(16).padStart(8, '0'), setTimer: () => ({ cancel: () => {} }),
      machineOf: () => B, changed: () => {}, rowsChanged: () => {}, lost: () => {},
    })
    expect(remote.post(B, post).taken).toHaveLength(8)
    const needs = new Needs({
      cards: () => [], remote: () => [], remoteRows: () => remote.remoteRows().map((each) => ({ row: each, machine: WIDE.repeat(39), newAt: 1 })),
      listed: () => true, voice: () => true, clarify: () => false, place: () => '', engineOf: () => 'claude', claimed: () => false,
      zone: () => ({ h24: false, offsetMin: () => 0 }), now: () => 1, clock: () => 1, uuid: () => '', rules: { clarify: false },
      times: { knows: () => false, opened: (_key, _what, at) => at, moved: () => {}, closed: () => {} },
    })
    const dial = new NeedsDial()
    dial.greeted(0)
    const frame = dial.frame(needs.rows(), () => ({ name: WIDE.repeat(39), machine: WIDE.repeat(39) }), 1, 99 * 86_400_000 + 1, false, true, true)
    expect(frame?.items).toHaveLength(8)
    return encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify({ ...frame, seq: Number.MAX_SAFE_INTEGER })))
  }

  it.each<[string, (line: string) => object]>([
    ['pane questions', (line) => row(line, {})],
    ['menus whose labels are at their longest', menu(41)],
    ['menus whose labels are at their shortest', menu(1)],
  ])('holds eight %s', (_, card) => {
    const longest = Array.from({ length: 239 }, (_each, n) => WIDE.repeat(239 - n)).find((line) => parseRowCard(card(line)))
    expect(longest).toBeDefined()
    expect(() => frameOf(card(longest!))).not.toThrow()
  })

  // What a menu's row may say on its own computer (limitMenu.ts): its card's line with the longest reset, and a pick's.
  // Its last choice in any row's words (#6018): a known row's short words, any other's own, or one for several.
  it.each([false, true])('refuses none of the menus a computer makes, its clock at 24 hours: %s', (h24) => {
    const labels = { stop: 'Stop', wait: 'Wait' }
    const forms = [[], ['Upgrade your plan'], ['Switch to usage credits'], ['Add funds to continue with usage credits'],
      [`${VI.repeat(13)}ab`], [`${VI.repeat(13)}abc`], ['  Request  usage\tcredits '], ['Switch to usage credits', 'Upgrade your plan']]
    for (const resets of [undefined, ...Array.from({ length: 400 }, (_, day) => day * 86_400_000 + 45_000_000)]) {
      for (const others of forms) {
        const { opts, line } = menuCard({ labels, others, ...(resets !== undefined && { resets }) }, 0, { h24, offsetMin: () => 0 })
        for (const text of [line, ...Object.values(MENU_LINES)]) {
          const card = row(text, { kind: 'menu', act: 'm', pick: true, opts })
          expect(parseRowCard(card), text).toMatchObject({ line: text, opts })
        }
      }
    }
  })
})

describe('parseNoticePost', () => {
  const agent = { id: AGENT, name: 'api', engine: 'claude', pane: true }
  const card = (over: Record<string, unknown> = {}): Record<string, unknown> =>
    ({ id: ID, kind: 'waiting', line: 'Waiting · Merge it?', sound: true, agent, ...over })
  const post = (over: Record<string, unknown> = {}): Record<string, unknown> =>
    ({ kind: 'post', machineId: B, restored: false, cards: [card()], ...over })
  const withAgent = (over: Record<string, unknown>) => post({ cards: [card({ agent: { ...agent, ...over } })] })
  const parsedCard = (over: Record<string, unknown> = {}) =>
    ({ id: ID, kind: 'waiting', line: 'Waiting · Merge it?', sound: true, agent: { id: AGENT, name: 'api', engine: 'claude', pane: true }, ...over })
  const parsed = (cards: unknown[] = [parsedCard()], restored = false, rows: unknown[] = []) =>
    ({ kind: 'post', machineId: B, restored, cards, rows })
  const sync = (over: Record<string, unknown> = {}) => ({ kind: 'sync', machineId: B, held: [], ...over })

  it.each<{ name: string; payload: Record<string, unknown>; want: unknown }>([
    { name: 'reads a post', payload: post(), want: parsed() },
    { name: 'reads a restored post', payload: post({ restored: true }), want: parsed(undefined, true) },
    { name: 'reads each kind of card', payload: post({ cards: [card({ id: '00000001', kind: 'proceeding' }), card({ id: '00000002', kind: 'plain' })] }),
      want: parsed([parsedCard({ id: '00000001', kind: 'proceeding' }), parsedCard({ id: '00000002', kind: 'plain' })]) },
    { name: 'reads a card with its whole text', payload: post({ cards: [card({ full: 'Waiting · Merge it? It is green.' })] }),
      want: parsed([parsedCard({ full: 'Waiting · Merge it? It is green.' })]) },
    { name: 'reads a Codex agent outside a pane, and one with no engine',
      payload: post({ cards: [card({ id: '00000001', agent: { ...agent, engine: 'codex', pane: false } }), card({ id: '00000002', agent: { id: AGENT, name: 'api', pane: false } })] }),
      want: parsed([parsedCard({ id: '00000001', agent: { id: AGENT, name: 'api', engine: 'codex', pane: false } }),
        parsedCard({ id: '00000002', agent: { id: AGENT, name: 'api', pane: false } })]) },
    { name: 'ignores extra fields', payload: post({ extra: 1, cards: [card({ extra: 2, agent: { ...agent, extra: 3 } })] }), want: parsed() },
    { name: 'reads an older computer\'s post, with no rows', payload: post({ rows: undefined }), want: parsed() },
    { name: 'reads a post of rows alone', payload: post({ cards: [], rows: [ROW] }), want: parsed([], false, [ROW]) },
    { name: 'reads a restored post of rows', payload: post({ restored: true, cards: [], rows: [ROW] }), want: parsed([], true, [ROW]) },
    { name: 'reads cards and rows together', payload: post({ rows: [ROW] }), want: parsed(undefined, false, [ROW]) },
    { name: 'reads a post of every row of its sender\'s', payload: post({ cards: [], rows: [ROW], all: true }),
      want: { ...parsed([], false, [ROW]), all: true } },
    // B started again with no row left (Builder's call 1): A closes those it holds from before.
    { name: 'reads a post that B holds no row', payload: post({ cards: [], rows: [], all: true }), want: { ...parsed([]), all: true } },

    { name: 'leaves out a row of a later CLI\'s kind, and it alone', payload: post({ rows: [LATER, ROW, LATER] }),
      want: { ...parsed(undefined, false, [ROW]), skipped: true } },
    { name: 'reads a post of a later CLI\'s row alone as one of none', payload: post({ cards: [], rows: [LATER] }),
      want: { ...parsed([]), skipped: true } },
    { name: 'leaves it out of a post of every row', payload: post({ cards: [], rows: [LATER, ROW], all: true }),
      want: { ...parsed([], false, [ROW]), skipped: true, all: true } },
    { name: 'leaves out a kind that names an object\'s own', payload: post({ rows: [{ ...ROW, kind: 'constructor' }] }),
      want: { ...parsed(), skipped: true } },
    { name: 'leaves out a kind of 32 letters', payload: post({ rows: [{ ...ROW, kind: 'k'.repeat(32) }] }), want: { ...parsed(), skipped: true } },
    { name: 'refuses a kind of 33 letters', payload: post({ rows: [{ ...ROW, kind: 'k'.repeat(33) }] }), want: MALFORMED },
    { name: 'refuses an empty kind', payload: post({ rows: [{ ...ROW, kind: '' }] }), want: MALFORMED },
    { name: 'refuses a kind that is not text', payload: post({ rows: [{ ...ROW, kind: 7 }] }), want: MALFORMED },
    { name: 'refuses a row with no kind', payload: post({ rows: [{ ...ROW, kind: undefined }] }), want: MALFORMED },
    { name: 'refuses a row that is not an object', payload: post({ rows: ['later'] }), want: MALFORMED },
    { name: 'refuses a known kind\'s bad field beside a later CLI\'s row', payload: post({ rows: [LATER, { ...ROW, act: 'm' }] }), want: MALFORMED },
    { name: 'counts a later CLI\'s rows among the forty', payload: post({ rows: Array(41).fill(LATER) }), want: MALFORMED },

    { name: 'refuses an unknown kind', payload: post({ kind: 'reset' }), want: MALFORMED },
    { name: 'refuses a frame with no kind', payload: post({ kind: undefined }), want: MALFORMED },
    { name: 'refuses another machine\'s post', payload: post({ machineId: 'machine-c' }), want: MISMATCH },
    { name: 'refuses a post that names no machine', payload: post({ machineId: undefined }), want: MISMATCH },
    { name: 'refuses a post that does not say whether it is restored', payload: post({ restored: undefined }), want: MALFORMED },
    { name: 'refuses a restored that is not a boolean', payload: post({ restored: 'no' }), want: MALFORMED },

    { name: 'refuses a post with no cards', payload: post({ cards: [] }), want: MALFORMED },
    { name: 'refuses a post with no cards and no rows', payload: post({ cards: [], rows: [] }), want: MALFORMED },
    { name: 'refuses rows that are not a list', payload: post({ cards: [], rows: ROW }), want: MALFORMED },
    { name: 'refuses a post past forty rows', payload: post({ cards: [], rows: rowIds(41).map((id) => ({ ...ROW, id, kind: 'wait', act: '' })) }),
      want: MALFORMED },
    { name: 'refuses one row id twice', payload: post({ cards: [], rows: [ROW, ROW] }), want: MALFORMED },
    { name: 'refuses a row past its bounds', payload: post({ cards: [], rows: [{ ...ROW, id: 'q0a1b2c3d' }] }), want: MALFORMED },
    { name: 'refuses a row among the cards', payload: post({ cards: [ROW] }), want: MALFORMED },
    { name: 'refuses an all that is false', payload: post({ cards: [], rows: [], all: false }), want: MALFORMED },
    { name: 'refuses an all that is not true', payload: post({ cards: [], rows: [], all: 1 }), want: MALFORMED },
    { name: 'refuses an all beside a card', payload: post({ rows: [], all: true }), want: MALFORMED },
    { name: 'refuses an all that is restored', payload: post({ restored: true, cards: [], rows: [], all: true }), want: MALFORMED },
    { name: 'refuses cards that are not a list', payload: post({ cards: card() }), want: MALFORMED },
    { name: 'refuses a post past forty cards', payload: post({ cards: ids(41).map((id) => card({ id })) }), want: MALFORMED },
    { name: 'refuses a card that is not an object', payload: post({ cards: ['card'] }), want: MALFORMED },
    { name: 'refuses one id twice', payload: post({ cards: [card(), card()] }), want: MALFORMED },
    { name: 'refuses an id in capitals', payload: post({ cards: [card({ id: '0A1B2C3D' })] }), want: MALFORMED },
    { name: 'refuses an id of seven', payload: post({ cards: [card({ id: '0a1b2c3' })] }), want: MALFORMED },
    { name: 'refuses an id of nine', payload: post({ cards: [card({ id: '0a1b2c3d4' })] }), want: MALFORMED },
    { name: 'refuses an id that is a number', payload: post({ cards: [card({ id: 12345678 })] }), want: MALFORMED },
    { name: 'refuses an unknown card kind', payload: post({ cards: [card({ kind: 'urgent' })] }), want: MALFORMED },
    { name: 'refuses a card with no kind', payload: post({ cards: [card({ kind: undefined })] }), want: MALFORMED },
    { name: 'refuses a sound that is not a boolean', payload: post({ cards: [card({ sound: 'yes' })] }), want: MALFORMED },

    { name: 'reads a line of 239 bytes', payload: post({ cards: [card({ line: `${VI.repeat(79)}ab` })] }),
      want: parsed([parsedCard({ line: `${VI.repeat(79)}ab` })]) },
    { name: 'refuses a line of 240 bytes, never cut', payload: post({ cards: [card({ line: VI.repeat(80) })] }), want: MALFORMED },
    { name: 'measures a line once cleaned for the dial', payload: post({ cards: [card({ line: `${'a'.repeat(236)}${EMOJI}` })] }),
      want: parsed([parsedCard({ line: `${'a'.repeat(236)}?` })]) },
    { name: 'refuses a line past its bytes once cleaned', payload: post({ cards: [card({ line: `${'a'.repeat(239)}${EMOJI}` })] }), want: MALFORMED },
    { name: 'refuses an empty line', payload: post({ cards: [card({ line: '' })] }), want: MALFORMED },
    { name: 'refuses a line that is not text', payload: post({ cards: [card({ line: 42 })] }), want: MALFORMED },

    { name: 'reads a whole text of 956 bytes', payload: post({ cards: [card({ full: `${VI.repeat(318)}ab` })] }),
      want: parsed([parsedCard({ full: `${VI.repeat(318)}ab` })]) },
    { name: 'refuses a whole text of 957 bytes', payload: post({ cards: [card({ full: VI.repeat(319) })] }), want: MALFORMED },
    { name: 'cleans the whole text for the dial', payload: post({ cards: [card({ full: `Look ${EMOJI}` })] }),
      want: parsed([parsedCard({ full: 'Look ?' })]) },
    { name: 'refuses an empty whole text', payload: post({ cards: [card({ full: '' })] }), want: MALFORMED },
    { name: 'refuses a whole text that is not text', payload: post({ cards: [card({ full: ['a'] })] }), want: MALFORMED },

    { name: 'refuses a card with no agent', payload: post({ cards: [card({ agent: undefined })] }), want: MALFORMED },
    { name: 'refuses an agent that is not an object', payload: post({ cards: [card({ agent: 'api' })] }), want: MALFORMED },
    { name: 'refuses an agent id that is not a UUID', payload: withAgent({ id: 'agent-1' }), want: MALFORMED },
    { name: 'refuses an agent id in capitals', payload: withAgent({ id: AGENT.toUpperCase() }), want: MALFORMED },
    { name: 'refuses an agent id with more after it', payload: withAgent({ id: `${AGENT}0` }), want: MALFORMED },
    { name: 'reads a name of 64 letters', payload: withAgent({ name: VI.repeat(64) }),
      want: parsed([parsedCard({ agent: { id: AGENT, name: VI.repeat(64), engine: 'claude', pane: true } })]) },
    { name: 'refuses a name of 65 letters', payload: withAgent({ name: VI.repeat(65) }), want: MALFORMED },
    { name: 'counts a name\'s letters once cleaned for the dial', payload: withAgent({ name: `${'x'.repeat(63)}${EMOJI}` }),
      want: parsed([parsedCard({ agent: { id: AGENT, name: `${'x'.repeat(63)}?`, engine: 'claude', pane: true } })]) },
    { name: 'refuses a name that is not text', payload: withAgent({ name: 7 }), want: MALFORMED },
    { name: 'refuses an unknown engine', payload: withAgent({ engine: 'gemini' }), want: MALFORMED },
    { name: 'refuses a null engine', payload: withAgent({ engine: null }), want: MALFORMED },
    { name: 'refuses a pane that is not a boolean', payload: withAgent({ pane: 1 }), want: MALFORMED },
  ])('$name', ({ payload, want }) => {
    expect(parseNoticePost(payload, B)).toEqual(want)
  })

  it('reads forty cards', () => {
    const forty = parseNoticePost(post({ cards: ids(40).map((id) => card({ id })) }), B)
    expect('cards' in forty && forty.cards.map(({ id }) => id)).toEqual(ids(40))
  })

  it('reads forty rows', () => {
    const forty = parseNoticePost(post({ cards: [], rows: rowIds(40).map((id) => ({ ...ROW, id, kind: 'wait', act: '' })) }), B)
    expect('rows' in forty && forty.rows.map(({ id }) => id)).toEqual(rowIds(40))
  })

  it.each<{ name: string; payload: Record<string, unknown>; want: unknown }>([
    // A host that knows rows and holds none is not one older than them, which says nothing of its rows.
    { name: 'reads a sync that holds nothing', payload: { kind: 'sync', machineId: B, held: [], heldRows: [] }, want: sync({ heldRows: [] }) },
    { name: 'reads an older computer\'s sync, with no rows', payload: { kind: 'sync', machineId: B, held: [] }, want: sync() },
    { name: 'reads a sync that holds forty', payload: { kind: 'sync', machineId: B, held: ids(40) }, want: sync({ held: ids(40) }) },
    { name: 'ignores a sync\'s extra fields', payload: { kind: 'sync', machineId: B, held: [ID], cards: [] }, want: sync({ held: [ID] }) },
    { name: 'reads the rows a sync holds', payload: { kind: 'sync', machineId: B, held: [ID], heldRows: ['u0a1b2c3d', 'q0a1b2c3d'] },
      want: sync({ held: [ID], heldRows: ['u0a1b2c3d', 'q0a1b2c3d'] }) },
    { name: 'reads a sync that holds forty rows', payload: { kind: 'sync', machineId: B, held: [], heldRows: rowIds(40) },
      want: sync({ heldRows: rowIds(40) }) },
    { name: 'refuses a sync past forty rows', payload: { kind: 'sync', machineId: B, held: [], heldRows: rowIds(41) }, want: MALFORMED },
    { name: 'refuses held rows that are not a list', payload: { kind: 'sync', machineId: B, held: [], heldRows: 'u0a1b2c3d' }, want: MALFORMED },
    { name: 'refuses a card id in the held rows', payload: { kind: 'sync', machineId: B, held: [], heldRows: [ID] }, want: MALFORMED },
    { name: 'refuses a row id in the held cards', payload: { kind: 'sync', machineId: B, held: ['u0a1b2c3d'] }, want: MALFORMED },
    { name: 'refuses a held row twice', payload: { kind: 'sync', machineId: B, held: [], heldRows: ['u0a1b2c3d', 'u0a1b2c3d'] }, want: MALFORMED },
    { name: 'refuses a sync past forty', payload: { kind: 'sync', machineId: B, held: ids(41) }, want: MALFORMED },
    { name: 'refuses a sync with no held', payload: { kind: 'sync', machineId: B }, want: MALFORMED },
    { name: 'refuses a held that is not a list', payload: { kind: 'sync', machineId: B, held: ID }, want: MALFORMED },
    { name: 'refuses a held id that is not one', payload: { kind: 'sync', machineId: B, held: ['0a1b2c3g'] }, want: MALFORMED },
    { name: 'refuses a held id twice', payload: { kind: 'sync', machineId: B, held: [ID, ID] }, want: MALFORMED },
    { name: 'refuses another machine\'s sync', payload: { kind: 'sync', machineId: 'machine-c', held: [] }, want: MISMATCH },
  ])('$name', ({ payload, want }) => {
    expect(parseNoticePost(payload, B)).toEqual(want)
  })
})

describe('parseNoticePostAnswer', () => {
  it.each<{ name: string; payload: Record<string, unknown>; want: unknown }>([
    { name: 'reads a take', payload: { taken: [ID], limited: [], dial: true }, want: { taken: [ID], limited: [], dial: true } },
    { name: 'reads a host with no dial', payload: { taken: [], limited: [], dial: false }, want: { taken: [], limited: [], dial: false } },
    { name: 'reads a limit', payload: { taken: [], limited: [ID], dial: true }, want: { taken: [], limited: [ID], dial: true } },
    { name: 'reads forty of each', payload: { taken: ids(40), limited: ids(40), dial: true }, want: { taken: ids(40), limited: ids(40), dial: true } },
    { name: 'ignores extra fields', payload: { ok: true, taken: [ID], limited: [], dial: true }, want: { taken: [ID], limited: [], dial: true } },
    { name: 'reads a row taken', payload: { taken: ['u0a1b2c3d'], limited: [], dial: true }, want: { taken: ['u0a1b2c3d'], limited: [], dial: true } },
    { name: 'reads cards and rows limited', payload: { taken: [], limited: [ID, 'w0a1b2c3d'], dial: true },
      want: { taken: [], limited: [ID, 'w0a1b2c3d'], dial: true } },
    { name: 'refuses a taken id of no row', payload: { taken: ['r0a1b2c3d'], limited: [], dial: true }, want: null },
    { name: 'refuses a refusal', payload: { error: 'NOT_ALLOWED' }, want: null },
    { name: 'refuses an older CLI\'s answer', payload: { error: 'UNSUPPORTED' }, want: null },
    { name: 'refuses a taken that is not a list', payload: { taken: ID, limited: [], dial: true }, want: null },
    { name: 'refuses a taken past forty', payload: { taken: ids(41), limited: [], dial: true }, want: null },
    { name: 'refuses a taken id that is not one', payload: { taken: ['card'], limited: [], dial: true }, want: null },
    { name: 'refuses a limited past forty', payload: { taken: [], limited: ids(41), dial: true }, want: null },
    { name: 'refuses an answer with no limited', payload: { taken: [ID], dial: true }, want: null },
    { name: 'refuses an answer with no dial', payload: { taken: [ID], limited: [] }, want: null },
    { name: 'refuses a dial that is not a boolean', payload: { taken: [ID], limited: [], dial: 'true' }, want: null },
  ])('$name', ({ payload, want }) => {
    expect(parseNoticePostAnswer(payload)).toEqual(want)
  })
})

describe('parseNoticeSyncAnswer', () => {
  const card = { id: ID, kind: 'plain', line: 'Look at the build', sound: false, agent: { id: AGENT, name: 'api', pane: false } }
  const restored = (over: Record<string, unknown> = {}) => ({ kind: 'post', machineId: B, restored: true, cards: [card], ...over })
  // `goneRows` undefined: an answer that left it out, from a computer older than rows.
  const read = (cards: unknown[], gone: string[], rows: unknown[] = [], goneRows?: string[]) =>
    ({ post: { kind: 'post', machineId: B, restored: true, cards, rows }, gone, goneRows })

  it.each<{ name: string; payload: Record<string, unknown>; want: unknown }>([
    { name: 'reads the open cards and the gone ids', payload: { ok: true, post: restored(), gone: ['00000001'] },
      want: read([card], ['00000001']) },
    { name: 'reads an answer with nothing open and nothing gone', payload: { ok: true, post: restored({ cards: [] }), gone: [] },
      want: read([], []) },
    { name: 'reads forty gone', payload: { ok: true, post: restored({ cards: [] }), gone: ids(40) },
      want: read([], ids(40)) },
    { name: 'reads the open rows and the gone row ids', payload: { ok: true, post: restored({ rows: [ROW] }), gone: [], goneRows: ['s0a1b2c3d'] },
      want: read([card], [], [ROW], ['s0a1b2c3d']) },
    { name: 'reads no row gone, which is not an answer that knows no rows', payload: { ok: true, post: restored({ rows: [ROW] }), gone: [], goneRows: [] },
      want: read([card], [], [ROW], []) },
    { name: 'reads forty rows gone', payload: { ok: true, post: restored({ cards: [], rows: [] }), gone: [], goneRows: rowIds(40) },
      want: read([], [], [], rowIds(40)) },
    { name: 'refuses an all in its post, which gone rows stand for', payload: { ok: true, post: restored({ cards: [], rows: [], all: true }), gone: [] },
      want: null },
    { name: 'leaves out a row of a later CLI\'s kind, its cards and other rows read', payload: { ok: true, post: restored({ rows: [LATER, ROW] }), gone: [], goneRows: [] },
      want: { post: { ...read([card], [], [ROW]).post, skipped: true }, gone: [], goneRows: [] } },
    { name: 'refuses a row whose kind is not text', payload: { ok: true, post: restored({ rows: [{ ...ROW, kind: 7 }] }), gone: [] }, want: null },
    { name: 'refuses a row past its bounds', payload: { ok: true, post: restored({ rows: [{ ...ROW, act: 'm' }] }), gone: [] }, want: null },
    { name: 'refuses rows past forty', payload: { ok: true, post: restored({ rows: rowIds(41).map((id) => ({ ...ROW, id, kind: 'wait', act: '' })) }), gone: [] },
      want: null },
    { name: 'refuses gone rows past forty', payload: { ok: true, post: restored(), gone: [], goneRows: rowIds(41) }, want: null },
    { name: 'refuses a card id in the gone rows', payload: { ok: true, post: restored(), gone: [], goneRows: [ID] }, want: null },
    { name: 'refuses a row id in the gone cards', payload: { ok: true, post: restored(), gone: ['u0a1b2c3d'] }, want: null },
    { name: 'refuses a refusal', payload: { error: 'NOT_ALLOWED' }, want: null },
    { name: 'refuses an older CLI\'s answer', payload: { error: 'UNSUPPORTED' }, want: null },
    { name: 'refuses a post that is not restored', payload: { ok: true, post: restored({ restored: false }), gone: [] }, want: null },
    { name: 'refuses a post that names another machine', payload: { ok: true, post: restored({ machineId: 'machine-c' }), gone: [] }, want: null },
    { name: 'refuses a post of another kind', payload: { ok: true, post: restored({ kind: 'sync' }), gone: [] }, want: null },
    { name: 'refuses a post that is not an object', payload: { ok: true, post: 'post', gone: [] }, want: null },
    { name: 'refuses a post past forty cards', payload: { ok: true, post: restored({ cards: ids(41).map((id) => ({ ...card, id })) }), gone: [] }, want: null },
    { name: 'refuses a post with a card past its bounds', payload: { ok: true, post: restored({ cards: [{ ...card, line: VI.repeat(80) }] }), gone: [] }, want: null },
    { name: 'refuses gone past forty', payload: { ok: true, post: restored(), gone: ids(41) }, want: null },
    { name: 'refuses an answer with no gone', payload: { ok: true, post: restored() }, want: null },
  ])('$name', ({ payload, want }) => {
    expect(parseNoticeSyncAnswer(payload, B)).toEqual(want)
  })

  it('reads forty restored cards', () => {
    const answer = parseNoticeSyncAnswer({ ok: true, post: restored({ cards: ids(40).map((id) => ({ ...card, id })) }), gone: [] }, B)
    expect(answer?.post.cards.map(({ id }) => id)).toEqual(ids(40))
  })
})

describe('parseNoticeAnswer', () => {
  it.each<{ name: string; payload: Record<string, unknown>; want: unknown }>([
    { name: 'reads a reply', payload: { id: ID, reply: 'Yes, merge it' }, want: { id: ID, reply: 'Yes, merge it' } },
    { name: 'reads a close', payload: { id: ID, close: true }, want: { id: ID, close: true } },
    { name: 'reads a reply of 16,384 bytes', payload: { id: ID, reply: `${VI.repeat(5461)}a` }, want: { id: ID, reply: `${VI.repeat(5461)}a` } },
    { name: 'ignores extra fields', payload: { id: ID, close: true, extra: 1 }, want: { id: ID, close: true } },
    { name: 'reads a Reply on a row', payload: { id: 'u0a1b2c3d', reply: 'Go on' }, want: { id: 'u0a1b2c3d', reply: 'Go on' } },
    { name: 'reads a close of a row', payload: { id: 'w0a1b2c3d', close: true }, want: { id: 'w0a1b2c3d', close: true } },
    { name: 'reads a pick', payload: { id: 'q0a1b2c3d', pick: 'wait' }, want: { id: 'q0a1b2c3d', pick: 'wait' } },
    { name: 'refuses a pick of no choice', payload: { id: 'q0a1b2c3d', pick: 'later' }, want: null },
    { name: 'refuses a pick on a card', payload: { id: ID, pick: 'wait' }, want: null },
    { name: 'refuses a reply and a pick at once', payload: { id: 'q0a1b2c3d', reply: 'yes', pick: 'wait' }, want: null },
    { name: 'refuses a close and a pick at once', payload: { id: 'q0a1b2c3d', close: true, pick: 'wait' }, want: null },
    { name: 'refuses an id of no row', payload: { id: 'r0a1b2c3d', close: true }, want: null },
    { name: 'refuses a reply past 16,384 bytes', payload: { id: ID, reply: VI.repeat(5462) }, want: null },
    { name: 'refuses an empty reply', payload: { id: ID, reply: '' }, want: null },
    { name: 'refuses a reply that is not text', payload: { id: ID, reply: ['yes'] }, want: null },
    { name: 'refuses a close that is not true', payload: { id: ID, close: false }, want: null },
    { name: 'refuses a reply and a close at once', payload: { id: ID, reply: 'yes', close: true }, want: null },
    { name: 'refuses neither', payload: { id: ID }, want: null },
    { name: 'refuses no id', payload: { reply: 'yes' }, want: null },
    { name: 'refuses an id that is not one', payload: { id: 'card-1', close: true }, want: null },
  ])('$name', ({ payload, want }) => {
    expect(parseNoticeAnswer(payload)).toEqual(want)
  })
})

describe('parseNoticeAnswerOutcome', () => {
  it.each<{ name: string; payload: Record<string, unknown>; want: unknown }>([
    { name: 'reads sent', payload: { outcome: 'sent' }, want: { outcome: 'sent' } },
    { name: 'reads held', payload: { outcome: 'held' }, want: { outcome: 'held' } },
    { name: 'reads closed', payload: { outcome: 'closed' }, want: { outcome: 'closed' } },
    { name: 'reads not sent with its words', payload: { outcome: 'not sent', message: 'Answered elsewhere.' },
      want: { outcome: 'not sent', message: 'Answered elsewhere.' } },
    { name: 'cleans the words as the dial draws them', payload: { outcome: 'not sent', message: `Not ${EMOJI} sent` },
      want: { outcome: 'not sent', message: 'Not ? sent' } },
    { name: 'reads words of 239 bytes', payload: { outcome: 'not sent', message: `${VI.repeat(79)}ab` },
      want: { outcome: 'not sent', message: `${VI.repeat(79)}ab` } },
    { name: 'ignores extra fields', payload: { outcome: 'sent', extra: 1 }, want: { outcome: 'sent' } },
    { name: 'refuses words past 239 bytes', payload: { outcome: 'not sent', message: VI.repeat(80) }, want: null },
    { name: 'refuses words that are not text', payload: { outcome: 'not sent', message: 7 }, want: null },
    { name: 'refuses empty words', payload: { outcome: 'not sent', message: '' }, want: null },
    { name: 'refuses an outcome it does not know', payload: { outcome: 'maybe' }, want: null },
    { name: 'refuses a refusal', payload: { error: 'NOT_ALLOWED' }, want: null },
  ])('$name', ({ payload, want }) => {
    expect(parseNoticeAnswerOutcome(payload)).toEqual(want)
  })
})

describe('parseNoticeClose', () => {
  it.each<{ name: string; payload: Record<string, unknown>; want: unknown }>([
    { name: 'reads a close', payload: { machineId: B, ids: [ID] }, want: { machineId: B, ids: [ID] } },
    { name: 'reads forty', payload: { machineId: B, ids: ids(40) }, want: { machineId: B, ids: ids(40) } },
    { name: 'ignores extra fields', payload: { machineId: B, ids: [ID], extra: 1 }, want: { machineId: B, ids: [ID] } },
    { name: 'reads cards and rows closed together', payload: { machineId: B, ids: [ID, 'u0a1b2c3d', 'q0a1b2c3d'] },
      want: { machineId: B, ids: [ID, 'u0a1b2c3d', 'q0a1b2c3d'] } },
    { name: 'refuses an id of no row', payload: { machineId: B, ids: ['x0a1b2c3d'] }, want: MALFORMED },
    { name: 'refuses another machine\'s close', payload: { machineId: 'machine-c', ids: [ID] }, want: MISMATCH },
    { name: 'refuses a close that names no machine', payload: { ids: [ID] }, want: MISMATCH },
    { name: 'refuses a close of none', payload: { machineId: B, ids: [] }, want: MALFORMED },
    { name: 'refuses a close past forty', payload: { machineId: B, ids: ids(41) }, want: MALFORMED },
    { name: 'refuses ids that are not a list', payload: { machineId: B, ids: ID }, want: MALFORMED },
    { name: 'refuses an id that is not one', payload: { machineId: B, ids: ['0a1b2c3'] }, want: MALFORMED },
    { name: 'refuses one id twice', payload: { machineId: B, ids: [ID, ID] }, want: MALFORMED },
  ])('$name', ({ payload, want }) => {
    expect(parseNoticeClose(payload, B)).toEqual(want)
  })
})
