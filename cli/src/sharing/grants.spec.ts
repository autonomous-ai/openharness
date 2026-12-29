import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { HarnessGrantStore, inviteSchema, writable } from './grants.js'

// Pass-through, each call that could write a file recorded: what a save does to its target.
const fsCalls = vi.hoisted(() => [] as Array<{ call: string; path: unknown; from?: unknown }>)
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => { fsCalls.push({ call: 'openSync', path: args[0] }); return actual.openSync(...args) },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => { fsCalls.push({ call: 'writeFileSync', path: args[0] }); return actual.writeFileSync(...args) },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => { fsCalls.push({ call: 'renameSync', path: args[1], from: args[0] }); return actual.renameSync(...args) },
  }
})
/** The recorded calls on [file] itself: an open or a write of it is a write in place. */
const callsOn = (file: string) => fsCalls.filter(c => c.path === file)

const roots: string[] = []
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harness-share-grants-')); roots.push(root)
  const path = join(root, 'permissions.json')
  let now = Date.now()
  const store = new HarnessGrantStore(path, () => now)
  const input = { machineId: 'machine', agentId: 'agent', recipientEmail: 'ken@example.test',
    name: 'CAD prototype', engine: 'codex', ownerPublicKey: 'public', expiresAt: new Date(now + 1000).toISOString() }
  return { store, path, input, advance: () => { now += 1001 }, reopen: () => new HarnessGrantStore(path, () => now) }
}
describe('durable harness sharing permissions', () => {
  it('normalizes emails and constrains invitation batches and expiry', () => {
    expect(inviteSchema.parse({ emails: ['  Ken@Example.Test '] }).emails).toEqual(['ken@example.test'])
    for (const invalid of [{ emails: [] }, { emails: ['bad'] }, { emails: ['a@example.test'], days: 365 },
      { emails: Array(21).fill('a@example.test') }]) expect(inviteSchema.safeParse(invalid).success).toBe(false)
  })
  it('takes days and permission as optional', () => {
    // No days: the owner keeps a live invitation's expiry (a permission switch), so no default may stand in for it.
    expect(inviteSchema.parse({ emails: ['a@b.co'] })).toEqual({ emails: ['a@b.co'], permission: 'read' })
    expect(inviteSchema.parse({ emails: ['a@b.co'], days: 90, permission: 'write' })).toEqual({ emails: ['a@b.co'], days: 90, permission: 'write' })
    expect(inviteSchema.safeParse({ emails: ['a@b.co'], permission: 'admin' }).success).toBe(false)
  })
  it('keeps an invitation\'s permission', () => {
    const f = fixture(), grant = f.store.invite({ ...f.input, permission: 'write' })
    expect(f.store.active(grant.id, 'ken@example.test', 'machine')?.permission).toBe('write')
    expect(new HarnessGrantStore(f.path).all()[0].permission).toBe('write')
    // The row's switch is the same invitation given again: the same id, the new permission.
    expect(f.store.invite({ ...f.input, permission: 'read' })).toMatchObject({ id: grant.id, permission: 'read' })
    expect(f.store.invite({ ...f.input, recipientEmail: 'diego@example.test' }).permission).toBe('read')
  })
  it('reads a saved grant without permission as read', () => {
    const f = fixture(), grant = f.store.invite({ ...f.input, permission: 'write' })
    const { permission: _permission, ...old } = grant
    writeFileSync(f.path, JSON.stringify([old]))
    expect(new HarnessGrantStore(f.path).list('machine', 'agent')).toEqual([{ ...grant, permission: 'read' }])
  })
  // A later version may save a permission this one does not know: it reads as read, the safe side, and the file stays
  // readable, or every invitation of this machine would be lost to it.
  it('reads a saved grant whose permission it does not know as read', () => {
    const f = fixture(), grant = f.store.invite({ ...f.input, permission: 'write' })
    writeFileSync(f.path, JSON.stringify([{ ...grant, permission: 'admin' }]))
    expect(new HarnessGrantStore(f.path).list('machine', 'agent')).toEqual([{ ...grant, permission: 'read' }])
  })
  it('writable', () => {
    expect(writable({ tab: null, permission: 'write' })).toBe(true)
    expect(writable({ tab: 't', permission: 'write' })).toBe(false)
    expect(writable({ tab: null, permission: 'read' })).toBe(false)
  })
  it('persists private grants and admits only the matching recipient, machine and live grant', () => {
    const f = fixture(); expect(f.store.all()).toEqual([])
    const grant = f.store.invite(f.input)
    expect(statSync(f.path).mode & 0o777).toBe(0o600)
    expect(new HarnessGrantStore(f.path).list('machine', 'agent')).toEqual([grant])
    expect(f.store.active(grant.id, 'ken@example.test', 'machine')).toEqual(grant)
    expect(f.store.active(grant.id, 'diego@example.test', 'machine')).toBeNull()
    expect(f.store.active(grant.id, 'ken@example.test', 'another-machine')).toBeNull()
    expect(f.store.active('missing', 'ken@example.test', 'machine')).toBeNull()
    expect(f.store.list('machine', 'another-agent')).toEqual([])
    f.advance(); expect(f.store.active(grant.id, 'ken@example.test', 'machine')).toBeNull()
  })
  it('renews idempotently, isolates permissions, and durably revokes before sync', () => {
    const f = fixture(), ken = f.store.invite(f.input)
    const diego = f.store.invite({ ...f.input, recipientEmail: 'diego@example.test' })
    f.store.synced(ken.id); expect(f.store.all().find(g => g.id === ken.id)?.pending).toBe(false)
    const renewed = f.store.invite({ ...f.input, name: 'Renamed' })
    expect(renewed.id).toBe(ken.id); expect(f.store.all()).toHaveLength(2)
    expect(f.store.revoke(ken.id, 'another-machine', 'agent')).toBe(false)
    expect(f.store.revoke(ken.id, 'machine', 'another-agent')).toBe(false)
    expect(f.store.revoke(ken.id, 'machine', 'agent')).toBe(true)
    expect(f.store.active(ken.id, ken.recipientEmail, 'machine')).toBeNull()
    expect(new HarnessGrantStore(f.path).list('machine', 'agent')).toEqual([diego])
    expect(JSON.parse(readFileSync(f.path, 'utf8')).find((g: { id: string }) => g.id === ken.id)).toMatchObject({ revoked: true, pending: true })
    const copy = f.store.all(); copy[0].name = 'tampered'
    expect(f.store.all()[0].name).not.toBe('tampered')
  })
  it('reads a permissions file from before shared tabs as hand-made grants', () => {
    const f = fixture(), grant = f.store.invite(f.input)
    const { tab: _tab, ...old } = grant
    writeFileSync(f.path, JSON.stringify([old]))
    expect(new HarnessGrantStore(f.path).list('machine', 'agent')).toEqual([{ ...grant, tab: null }])
  })
  it('fails closed on corrupt state instead of silently forgetting permissions', () => {
    const f = fixture(); writeFileSync(f.path, '{broken')
    expect(() => new HarnessGrantStore(f.path)).toThrow('permissions file could not be read')
  })
  it('the save goes through a temporary file renamed onto the target', () => {
    const f = fixture(), before = f.store.invite(f.input)
    fsCalls.length = 0
    f.store.synced(before.id)
    const onto = callsOn(f.path)
    expect(onto.map(c => c.call)).toEqual(['renameSync'])
    expect(dirname(String(onto[0].from))).toBe(dirname(f.path))
    expect(new HarnessGrantStore(f.path).all()[0].pending).toBe(false)
  })
})

describe('a grant\'s chat mark', () => {
  const MARK = { sessionId: 's', cursor: 'c3' }
  const later = (expiresAt: string) => new Date(Date.parse(expiresAt) + 7 * 86400_000).toISOString()

  it('starts with none at a first invite, and keeps the one marked() saves', () => {
    const f = fixture(), grant = f.store.invite(f.input)
    expect(grant.mark).toBeNull()
    expect(f.store.marked(grant.id, grant.expiresAt, MARK)).toBe(true)
    expect(f.store.all()[0].mark).toEqual(MARK)
    expect(f.reopen().all()[0].mark).toEqual(MARK)
  })

  it('keeps the mark of a live invitation given again: with days, without, and switched to write and back', () => {
    const f = fixture(), grant = f.store.invite(f.input)
    f.store.marked(grant.id, grant.expiresAt, MARK)
    for (const again of [{ ...f.input, expiresAt: later(grant.expiresAt) }, f.input,
      { ...f.input, permission: 'write' as const }, { ...f.input, permission: 'read' as const }])
      expect(f.store.invite(again)).toMatchObject({ id: grant.id, mark: MARK })
    expect(f.reopen().all()[0].mark).toEqual(MARK)
  })

  // The guest gets access afresh, so the turns before it are not theirs to read.
  it('gives no mark to an invitation after a revoke or after the grant expired', () => {
    const f = fixture(), grant = f.store.invite(f.input)
    f.store.marked(grant.id, grant.expiresAt, MARK)
    f.store.revoke(grant.id, 'machine', 'agent')
    expect(f.store.invite(f.input)).toMatchObject({ id: grant.id, mark: null })
    expect(f.store.marked(grant.id, grant.expiresAt, MARK)).toBe(true)
    f.advance()
    expect(f.store.invite({ ...f.input, expiresAt: later(grant.expiresAt) })).toMatchObject({ id: grant.id, mark: null })
    expect(f.reopen().all()[0].mark).toBeNull()
  })

  // A mark read for a grant that has since changed would be older than the guest's access: it is never saved.
  it('refuses a mark for a revoked grant, another expiry, a grant already marked or one out of bounds, writing nothing', () => {
    const f = fixture(), grant = f.store.invite(f.input)
    const bob = f.store.invite({ ...f.input, recipientEmail: 'bob@example.test' })
    f.store.revoke(bob.id, 'machine', 'agent')
    const renewed = f.store.invite({ ...f.input, expiresAt: later(grant.expiresAt) })
    let saved = readFileSync(f.path, 'utf8')
    for (const [id, expiresAt, mark] of [[bob.id, bob.expiresAt, MARK], [grant.id, grant.expiresAt, MARK],
      ['missing', renewed.expiresAt, MARK], [grant.id, renewed.expiresAt, { sessionId: 's', cursor: 'x'.repeat(257) }],
      [grant.id, renewed.expiresAt, { sessionId: '', cursor: null }]] as const)
      expect(f.store.marked(id, expiresAt, mark)).toBe(false)
    expect(readFileSync(f.path, 'utf8')).toBe(saved)
    expect(f.store.all().map(g => g.mark)).toEqual([null, null])
    expect(f.store.marked(grant.id, renewed.expiresAt, MARK)).toBe(true)
    saved = readFileSync(f.path, 'utf8')
    expect(f.store.marked(grant.id, renewed.expiresAt, { sessionId: 's2', cursor: 'c9' })).toBe(false)
    expect(readFileSync(f.path, 'utf8')).toBe(saved)
    expect(f.store.all().find(g => g.id === grant.id)?.mark).toEqual(MARK)
  })

  it('takes a session\'s start and a 256-character cursor as a mark', () => {
    const f = fixture(), grant = f.store.invite(f.input), bob = f.store.invite({ ...f.input, recipientEmail: 'bob@example.test' })
    expect(f.store.marked(grant.id, grant.expiresAt, { sessionId: null, cursor: null })).toBe(true)
    expect(f.store.marked(bob.id, bob.expiresAt, { sessionId: 'x'.repeat(256), cursor: 'y'.repeat(256) })).toBe(true)
    expect(f.reopen().all().map(g => g.mark)).toEqual([{ sessionId: null, cursor: null }, { sessionId: 'x'.repeat(256), cursor: 'y'.repeat(256) }])
  })

  it('loads grants saved before marks with none, and lists the live ones of a machine still to mark', () => {
    const f = fixture(), grant = f.store.invite(f.input), bob = f.store.invite({ ...f.input, recipientEmail: 'bob@example.test' })
    const gone = f.store.invite({ ...f.input, recipientEmail: 'ann@example.test' })
    f.store.revoke(gone.id, 'machine', 'agent')
    f.store.invite({ ...f.input, machineId: 'another-machine' })
    writeFileSync(f.path, JSON.stringify(f.store.all().map(({ mark: _mark, ...g }) => g)))
    const store = f.reopen()
    expect(store.all().map(g => g.mark)).toEqual([null, null, null, null])
    expect(store.unmarked('machine')).toEqual([grant, bob])
    store.marked(grant.id, grant.expiresAt, MARK)
    expect(store.unmarked('machine')).toEqual([bob])
    f.advance()
    expect(store.unmarked('machine')).toEqual([])
  })

  // Share's 30 s pass marks the session such a grant's agent meets, so its guest's windows go on under it (owner.ts).
  it('lists a live grant whose mark found no session among those to mark, until its mark names one', () => {
    const f = fixture(), grant = f.store.invite(f.input), NONE = { sessionId: null, cursor: null }
    f.store.marked(grant.id, grant.expiresAt, NONE)
    expect(f.store.unmarked('machine')).toEqual([{ ...grant, mark: NONE }])
    f.store.sessionMarked(grant.id, grant.expiresAt, MARK)
    expect(f.store.unmarked('machine')).toEqual([])
  })

  // What the release before marks does with one: zod strips a key its schema does not name, so the file stays readable.
  it('loads a record with a key it does not know', () => {
    const f = fixture(), grant = f.store.invite(f.input)
    writeFileSync(f.path, JSON.stringify([{ ...grant, future: 1 }]))
    expect(f.reopen().all()).toEqual([grant])
  })

  // A later version may save a mark this one cannot read: it is taken again, and every grant of the file stays.
  it('loads a mark it cannot read as none', () => {
    const f = fixture(), grant = f.store.invite(f.input)
    for (const mark of [{ sessionId: 's', cursor: 'x'.repeat(300) }, { sessionId: 5, cursor: 'c' }, { sessionId: 's' }, 'c3']) {
      writeFileSync(f.path, JSON.stringify([{ ...grant, mark }]))
      expect(f.reopen().all()).toEqual([{ ...grant, mark: null }])
    }
  })

  // A Codex agent binds its thread only once its first turn has started, so a grant given in that moment finds no session.
  // The session Share meets later is marked at its newest turn, never at its start: that first turn may have begun before
  // the grant (leader, 2026-12-18).
  it('marks the session a mark that found none meets, at a turn, under the same checks as marked()', () => {
    const f = fixture(), grant = f.store.invite(f.input), bob = f.store.invite({ ...f.input, recipientEmail: 'bob@example.test' })
    const NONE = { sessionId: null, cursor: null }
    // A grant with no mark yet is marked()'s.
    expect(f.store.sessionMarked(grant.id, grant.expiresAt, MARK)).toBe(false)
    f.store.marked(grant.id, grant.expiresAt, NONE)
    f.store.marked(bob.id, bob.expiresAt, NONE)
    f.store.revoke(bob.id, 'machine', 'agent')
    const saved = readFileSync(f.path, 'utf8')
    for (const [id, expiresAt, mark] of [[grant.id, grant.expiresAt, { sessionId: 's', cursor: null }], [grant.id, grant.expiresAt, NONE],
      [grant.id, later(grant.expiresAt), MARK], ['missing', grant.expiresAt, MARK], [bob.id, bob.expiresAt, MARK],
      [grant.id, grant.expiresAt, { sessionId: 's', cursor: 'x'.repeat(257) }]] as const)
      expect(f.store.sessionMarked(id, expiresAt, mark)).toBe(false)
    expect(readFileSync(f.path, 'utf8')).toBe(saved)
    expect(f.store.sessionMarked(grant.id, grant.expiresAt, MARK)).toBe(true)
    expect(f.reopen().all().find(g => g.id === grant.id)?.mark).toEqual(MARK)
    // Once it names a session, it is kept.
    expect(f.store.sessionMarked(grant.id, grant.expiresAt, { sessionId: 's2', cursor: 'c9' })).toBe(false)
    expect(f.store.all().find(g => g.id === grant.id)?.mark).toEqual(MARK)
  })
})

describe('observer grants derived from shared tabs', () => {
  const DAY = 86400_000, TAB = 'a'.repeat(24)
  function derived() {
    const root = mkdtempSync(join(tmpdir(), 'harness-share-derive-')); roots.push(root)
    const path = join(root, 'permissions.json')
    let now = Date.parse('2026-10-16T00:00:00.000Z')
    const store = new HarnessGrantStore(path, () => now)
    const want = (email: string, over: Record<string, string> = {}) => ({ agentId: 'api', email, tab: TAB, name: 'api', engine: 'codex', ownerPublicKey: 'public', ...over })
    const expiry = () => new Date(now + 30 * DAY).toISOString()
    return { store, path, want, expiry, advance: (ms: number) => { now += ms } }
  }

  it('invites every wanted observer, tagged by its tab, and hides them from the person\'s own list', () => {
    const f = derived()
    const { invited, revoked } = f.store.derive('machine', [f.want('Alice@Example.com'), f.want('carol@example.com')], f.expiry(), 7 * DAY)
    expect(revoked).toEqual([])
    expect(invited.map(g => [g.recipientEmail, g.tab, g.pending, g.name, g.engine])).toEqual([
      ['alice@example.com', TAB, true, 'api', 'codex'], ['carol@example.com', TAB, true, 'api', 'codex']])
    expect(f.store.active(invited[0].id, 'alice@example.com', 'machine')).toMatchObject({ tab: TAB })
    // The Share dialog lists only the grants a person made; derived ones are the tab's.
    expect(f.store.list('machine', 'api')).toEqual([])
    // Nothing changes when nothing is due: no save, nothing to publish.
    expect(f.store.derive('machine', [f.want('alice@example.com'), f.want('carol@example.com')], f.expiry(), 7 * DAY)).toEqual({ invited: [], revoked: [] })
    expect(new HarnessGrantStore(f.path).all()).toHaveLength(2)
  })

  it('renews a derived grant only once it is within the renewal window, keeping its id', () => {
    const f = derived()
    const [first] = f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY).invited
    f.store.synced(first.id)
    f.advance(22 * DAY)
    expect(f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY).invited).toEqual([])
    f.advance(2 * DAY)
    const [renewed] = f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY).invited
    expect(renewed).toMatchObject({ id: first.id, createdAt: first.createdAt, pending: true, expiresAt: f.expiry() })
    // A renamed harness is published again under the same id.
    const [renamed] = f.store.derive('machine', [f.want('alice@example.com', { name: 'api v2' })], f.expiry(), 7 * DAY).invited
    expect(renamed).toMatchObject({ id: first.id, name: 'api v2' })
    expect(f.store.derive('machine', [f.want('alice@example.com', { name: 'api v2', engine: 'claude' })], f.expiry(), 7 * DAY).invited).toHaveLength(1)
  })

  it('revokes a derived grant no longer wanted, and the same id comes back when the member is added again', () => {
    const f = derived()
    const [alice, carol] = f.store.derive('machine', [f.want('alice@example.com'), f.want('carol@example.com')], f.expiry(), 7 * DAY).invited
    const { invited, revoked } = f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY)
    expect(invited).toEqual([])
    expect(revoked).toEqual([expect.objectContaining({ id: carol.id, revoked: true, pending: true })])
    expect(f.store.active(carol.id, 'carol@example.com', 'machine')).toBeNull()
    expect(f.store.active(alice.id, 'alice@example.com', 'machine')).not.toBeNull()
    // Revoked once is enough: a second pass has nothing to do.
    expect(f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY)).toEqual({ invited: [], revoked: [] })
    const [again] = f.store.derive('machine', [f.want('alice@example.com'), f.want('carol@example.com')], f.expiry(), 7 * DAY).invited
    expect(again).toMatchObject({ id: carol.id, revoked: false, pending: true })
    // A grant of another machine is never this machine's to revoke.
    const other = derived()
    other.store.derive('elsewhere', [other.want('alice@example.com')], other.expiry(), 7 * DAY)
    expect(other.store.derive('machine', [], other.expiry(), 7 * DAY).revoked).toEqual([])
  })

  it('never touches a live hand-made grant, which wins for the same harness and email', () => {
    const f = derived()
    const manual = f.store.invite({ machineId: 'machine', agentId: 'api', recipientEmail: 'alice@example.com', name: 'CAD',
      engine: 'codex', ownerPublicKey: 'public', expiresAt: new Date(Date.parse(f.expiry()) + DAY).toISOString() })
    expect(manual.tab).toBeNull()
    expect(f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY)).toEqual({ invited: [], revoked: [] })
    expect(f.store.derive('machine', [], f.expiry(), 7 * DAY)).toEqual({ invited: [], revoked: [] })
    expect(f.store.list('machine', 'api')).toEqual([manual])
    // Inviting by hand an email the tab already grants makes the grant the person's: the tab no longer revokes it.
    const [carol] = f.store.derive('machine', [f.want('carol@example.com')], f.expiry(), 7 * DAY).invited
    const taken = f.store.invite({ machineId: 'machine', agentId: 'api', recipientEmail: 'carol@example.com', name: 'CAD',
      engine: 'codex', ownerPublicKey: 'public', expiresAt: f.expiry() })
    expect(taken).toMatchObject({ id: carol.id, tab: null })
    expect(f.store.derive('machine', [], f.expiry(), 7 * DAY).revoked).toEqual([])
    // Once the person removes theirs, the tab may grant it again, under the same id.
    f.store.revoke(manual.id, 'machine', 'api')
    expect(f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY).invited).toEqual([expect.objectContaining({ id: manual.id, tab: TAB })])
  })

  it('marks a derived grant as a person\'s: none when new or taken over after a revoke, kept while it lives', () => {
    const f = derived(), MARK = { sessionId: 's', cursor: 'c3' }
    const [alice] = f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY).invited
    expect(alice.mark).toBeNull()
    expect(f.store.marked(alice.id, alice.expiresAt, MARK)).toBe(true)
    f.advance(24 * DAY)
    expect(f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY).invited).toEqual([expect.objectContaining({ id: alice.id, mark: MARK })])
    expect(f.store.derive('machine', [f.want('alice@example.com', { name: 'api v2' })], f.expiry(), 7 * DAY).invited).toEqual([expect.objectContaining({ id: alice.id, mark: MARK })])
    // A person's invitation over the tab's live grant keeps what the guest already reads.
    expect(f.store.invite({ machineId: 'machine', agentId: 'api', recipientEmail: 'alice@example.com', name: 'CAD',
      engine: 'codex', ownerPublicKey: 'public', expiresAt: f.expiry() })).toMatchObject({ id: alice.id, tab: null, mark: MARK })
    f.store.revoke(alice.id, 'machine', 'api')
    const [taken] = f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY).invited
    expect(taken).toMatchObject({ id: alice.id, tab: TAB, mark: null })
    // A member the roster drops and lists again gets access afresh too.
    f.store.marked(alice.id, taken.expiresAt, MARK)
    expect(f.store.derive('machine', [], f.expiry(), 7 * DAY).revoked).toEqual([expect.objectContaining({ id: alice.id })])
    expect(f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY).invited).toEqual([expect.objectContaining({ id: alice.id, mark: null })])
    expect(new HarnessGrantStore(f.path).all()[0].mark).toBeNull()
  })

  it('derives read grants only', () => {
    const f = derived()
    const manual = f.store.invite({ machineId: 'machine', agentId: 'api', recipientEmail: 'alice@example.com', name: 'CAD',
      engine: 'codex', ownerPublicKey: 'public', expiresAt: f.expiry(), permission: 'write' })
    f.store.revoke(manual.id, 'machine', 'api')
    const [taken] = f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY).invited
    expect(taken).toMatchObject({ id: manual.id, tab: TAB, permission: 'read' })
    expect(f.store.active(manual.id, 'alice@example.com', 'machine')?.permission).toBe('read')
  })

  it('refuses to remove a derived grant by hand, and grants one email once however many tabs list it', () => {
    const f = derived()
    const { invited } = f.store.derive('machine', [f.want('alice@example.com'), f.want('alice@example.com', { tab: 'b'.repeat(24) }),
      f.want('not an email')], f.expiry(), 7 * DAY)
    expect(invited).toEqual([expect.objectContaining({ recipientEmail: 'alice@example.com', tab: TAB })])
    expect(f.store.revoke(invited[0].id, 'machine', 'api')).toBe(false)
    expect(f.store.active(invited[0].id, 'alice@example.com', 'machine')).not.toBeNull()
  })

  it('publishes a refused derived grant again once its refusal is old enough, and keeps it waiting before then', () => {
    const f = derived()
    const [alice] = f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY).invited
    f.store.failed(alice.id, 'This machine is not available to share.')
    const failedAt = f.store.all()[0].failedAt!
    expect(f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY).invited).toEqual([])
    expect(f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY, failedAt - 1).invited).toEqual([])
    const [retried] = f.store.derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY, failedAt).invited
    expect(retried).toMatchObject({ id: alice.id, pending: true, publicationError: null, failedAt: null })
    // A refusal saved before it had a time is as old as can be.
    f.store.failed(alice.id, 'refused')
    writeFileSync(f.path, JSON.stringify(f.store.all().map(({ failedAt: _f, ...g }) => g)))
    expect(new HarnessGrantStore(f.path).derive('machine', [f.want('alice@example.com')], f.expiry(), 7 * DAY, 0).invited).toHaveLength(1)
  })

  it('names a harness the roster leaves unnamed, within what the backend accepts', () => {
    const f = derived()
    const { invited } = f.store.derive('machine', [f.want('alice@example.com', { name: '   ' }),
      f.want('bob@example.com', { agentId: 'web', name: 'x'.repeat(200) })], f.expiry(), 7 * DAY)
    expect(invited.map(g => g.name)).toEqual(['Harness', 'x'.repeat(160)])
  })
})
