import { describe, expect, it } from 'vitest'
import { MachineKeys } from './machineKeys.js'
import type { DevLogMember } from './deviceLog.js'

const X = 'c'.repeat(32)
const named = (n: number, machineId = ''): DevLogMember =>
  ({ pub: `k${n}`, kind: machineId ? 'machine' : 'viewer', machineId, label: 'x', addedAt: 1 }) as DevLogMember
const list = (count: number): DevLogMember[] => Array.from({ length: count }, (_, i) => named(i))
const people = (count: number): Set<string> => new Set(Array.from({ length: count }, (_, i) => `p${i}`))
const keys = (byPerson: Set<string> = new Set(), pinned: Array<[string, string]> = [], former: Array<[string, string]> = []): MachineKeys =>
  new MachineKeys(new Map(pinned), new Map(former.map(([id, pub]) => [id, { pub, letGo: false }])), byPerson)

describe('room for a link', () => {
  it.each<[string, MachineKeys, DevLogMember[], boolean]>([
    ['a new computer, one place left on the account’s list', keys(), list(255), true],
    ['a new computer, none left', keys(), list(256), false],
    ['one the full list names', keys(), [...list(255), named(300, X)], true],
    ['one known here once, the full list without it', keys(new Set(), [], [[X, 'was']]), list(256), false],
    ['one linked here, the full list without it', keys(new Set(), [[X, 'is']]), list(256), true],
    ['the person’s links but one, and as many on the list', keys(people(255)), list(255), true],
    ['the person’s links alone, all the places', keys(people(256)), [], false],
    ['one of them linked again', keys(people(256), [[X, 'p7']]), [], true],
    ['one another device brought, beside all of them', keys(people(256), [[X, 'brought']]), [], false],
    ['computers other devices brought do not count', keys(new Set(), Array.from({ length: 256 }, (_, i) => [String(i), `b${i}`])), list(10), true],
  ])('%s', (_name, had, active, room) => {
    expect(had.roomFor(X, active)).toBe(room)
  })
})
