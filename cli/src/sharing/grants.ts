import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { atomicWriteFile } from '../lib/secureState.js'

export const emailSchema = z.string().trim().toLowerCase().email().max(254)
/** 'write': the guest may type into the harness; 'read' only watches. Read when absent, the safe side. */
const permissionSchema = z.enum(['read', 'write']).default('read')
export const inviteSchema = z.object({
  emails: z.array(emailSchema).min(1).max(20),
  // No default: what an absent expiry means is the owner's call (owner.ts `harness_share_invite`), as a switch of
  // permission is the same invitation given again with no expiry.
  days: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional(),
  permission: permissionSchema,
})
/** Where the agent's transcript stood when a guest got access: its session then, and that session's newest turn cursor
 *  (the core's own opaque `before`), null for the session's start. Both bounded, so a grant record stays small. */
const markSchema = z.object({ sessionId: z.string().min(1).max(256).nullable(), cursor: z.string().min(1).max(256).nullable() })
export type ChatMark = z.infer<typeof markSchema>
const grantSchema = z.object({
  id: z.string().uuid(), machineId: z.string().min(1), agentId: z.string().min(1),
  recipientEmail: emailSchema, name: z.string(), engine: z.string().nullable(),
  ownerPublicKey: z.string(), expiresAt: z.string().datetime(), createdAt: z.string().datetime(),
  revoked: z.boolean().default(false), pending: z.boolean().default(false),
  publicationError: z.string().nullable().default(null),
  // The shared tab a derived grant came from (sharing/rosterGrants.ts); null for one a person made in the Share
  // dialog, and for every grant saved before shared tabs.
  tab: z.string().nullable().default(null),
  // When the backend last refused it: a derived grant is tried again from then on (`derive`'s `retryFailedBefore`).
  failedAt: z.number().nullable().default(null),
  // Every grant saved before write invitations reads as read, and so does one a later version saved with a permission
  // this one does not know: the file stays readable, as every invitation of this machine is in it.
  permission: permissionSchema.catch('read'),
  // The guest's Chat holds only the turns after it. Null until Share takes it, and for every grant saved before Chat. One
  // a later version saved that this one cannot read is taken again: the file stays readable.
  mark: markSchema.nullable().default(null).catch(null),
})
export type HarnessGrant = z.infer<typeof grantSchema>
/** What a person gives in an invitation; a permission left out is read. */
type Invitation = Omit<HarnessGrant, 'id' | 'createdAt' | 'pending' | 'revoked' | 'publicationError' | 'tab' | 'failedAt' | 'permission' | 'mark'>
  & Partial<Pick<HarnessGrant, 'permission'>>
/** Whether a grant's guest may control the terminal: only an invitation a person made as write. A shared tab's grant
 *  is never one, whatever its file says. */
export function writable(grant: Pick<HarnessGrant, 'tab' | 'permission'>): boolean {
  return grant.tab === null && grant.permission === 'write'
}
/** An observer a shared tab's roster wants for one of this machine's harnesses (`derive`). */
interface DerivedGrant { agentId: string; email: string; tab: string; name: string; engine: string | null; ownerPublicKey: string }
/** The backend's bounds on a share's name (backend/src/routes/harnessShares.ts): a roster allows 200 characters, and
 *  an empty one once its control characters are taken out. */
const shareName = (name: string): string => name.trim().slice(0, 160) || 'Harness'

/** Durable owner-side authority. Revocation is saved before it can close observers or call a relay. */
export class HarnessGrantStore {
  private grants: HarnessGrant[]
  constructor(private readonly path: string, private readonly now = () => Date.now()) {
    try { this.grants = z.array(grantSchema).parse(JSON.parse(readFileSync(path, 'utf8'))) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('The harness sharing permissions file could not be read.')
      this.grants = []
    }
  }
  private save(next: HarnessGrant[]): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
    atomicWriteFile(this.path, JSON.stringify(next), 'cache')
    this.grants = next
  }
  all(): HarnessGrant[] { return this.grants.map(g => ({ ...g })) }
  active(id: string, email: string, machineId: string): HarnessGrant | null {
    const grant = this.grants.find(g => g.id === id && g.machineId === machineId
      && g.recipientEmail === email && !g.revoked && !g.publicationError && Date.parse(g.expiresAt) > this.now())
    return grant ? { ...grant } : null
  }
  /** The live grants a person made for a harness: the Share dialog's list, what a private link counts as invited and
   *  what turning a link off takes back. A shared tab's derived grants are the tab's, and never among them. */
  list(machineId: string, agentId: string): HarnessGrant[] {
    return this.all().filter(g => g.machineId === machineId && g.agentId === agentId && !g.revoked && g.tab === null)
  }
  /** The mark a grant given over [previous] keeps. A guest who gets access afresh (none before, removed, or expired) reads
   *  only the turns from then on, so theirs is taken again; a live grant renewed, renamed or switched keeps its own. */
  private markKept(previous: HarnessGrant | undefined): ChatMark | null {
    return !previous || previous.revoked || Date.parse(previous.expiresAt) <= this.now() ? null : previous.mark
  }
  invite(input: Invitation): HarnessGrant {
    const previous = this.grants.find(g => g.machineId === input.machineId && g.agentId === input.agentId
      && g.recipientEmail === input.recipientEmail)
    const grant = grantSchema.parse({ ...input, id: previous?.id ?? randomUUID(),
      createdAt: previous?.createdAt ?? new Date(this.now()).toISOString(), pending: true, revoked: false, publicationError: null,
      mark: this.markKept(previous) })
    this.save([...this.grants.filter(g => g.id !== grant.id), grant])
    return { ...grant }
  }
  /**
   * Save the mark Share read for a grant, only while the grant is as it was when the read began: one revoked, given
   * again with another expiry (an add after a revoke) or marked meanwhile keeps what it has, as that read may predate
   * the guest's access. A mark out of the file's bounds is refused, or the store would hold one a reload drops.
   */
  marked(id: string, expiresAt: string, mark: ChatMark): boolean {
    const parsed = markSchema.safeParse(mark)
    const grant = this.grants.find(g => g.id === id)
    if (!parsed.success || !grant || grant.revoked || grant.mark !== null || grant.expiresAt !== expiresAt) return false
    this.save(this.grants.map(g => g.id === id ? { ...g, mark: parsed.data } : g))
    return true
  }
  /**
   * Save the mark of the session Share met for a grant whose mark found none, under `marked`'s checks. A Codex agent binds
   * its thread only once its first turn has started, so a grant given in that moment finds no session, and that first
   * turn may have begun before the grant: the mark is the session's newest turn then, never its start (leader,
   * 2026-12-18). Saved, so the guest's next windows begin there too, not only the one open as it was met.
   */
  sessionMarked(id: string, expiresAt: string, mark: ChatMark): boolean {
    const parsed = markSchema.safeParse(mark)
    const grant = this.grants.find(g => g.id === id)
    if (!parsed.success || parsed.data.sessionId === null || parsed.data.cursor === null || !grant || grant.revoked
      || grant.mark?.sessionId !== null || grant.expiresAt !== expiresAt) return false
    this.save(this.grants.map(g => g.id === id ? { ...g, mark: parsed.data } : g))
    return true
  }
  /** This machine's live grants still to mark: those with no mark yet (fresh ones whose agent Share could not resolve,
   *  and those saved before Chat), and those whose mark found no session (`sessionMarked`). */
  unmarked(machineId: string): HarnessGrant[] {
    return this.all().filter(g => g.machineId === machineId && !g.revoked && (g.mark === null || g.mark.sessionId === null)
      && Date.parse(g.expiresAt) > this.now())
  }
  synced(id: string): void {
    this.save(this.grants.map(g => g.id === id ? { ...g, pending: false } : g))
  }
  failed(id: string, publicationError: string): void {
    this.save(this.grants.map(g => g.id === id ? { ...g, pending: false, publicationError, failedAt: this.now() } : g))
  }
  /** A person's removal: a derived grant is refused, the tab's roster decides it (`derive`). */
  revoke(id: string, machineId: string, agentId: string): boolean {
    const found = this.grants.some(g => g.id === id && g.machineId === machineId && g.agentId === agentId && g.tab === null)
    if (found) this.save(this.grants.map(g => g.id === id ? { ...g, revoked: true, pending: true } : g))
    return found
  }
  /**
   * Bring this machine's derived grants to what the rosters want: invite each one missing, publish again one renamed
   * or within `renewBefore` of its expiry, and revoke each derived grant no longer wanted, all in one save. A live grant a
   * person made wins for the same harness and email and is never touched; a revoked one may be taken over. Each
   * (machine, harness, email) keeps one id for good, so a member removed and added again is the same share to the
   * backend and to their inventory. One email in several tabs is granted once, under the first tab that lists it.
   * A derived grant the backend refused at or before `retryFailedBefore` is published again: the person never sees it
   * in the Share list to retry it, and a refusal that has passed (a machine available again) must not last until renewal.
   */
  derive(machineId: string, want: DerivedGrant[], expiresAt: string, renewBefore: number, retryFailedBefore = -Infinity): { invited: HarnessGrant[]; revoked: HarnessGrant[] } {
    const wanted = new Map<string, DerivedGrant>()
    for (const w of want) {
      // A roster's email is the owner's word, up to 254 characters of anything: one the backend would refuse is left out.
      const email = emailSchema.safeParse(w.email)
      if (!email.success) continue
      const key = `${w.agentId}\n${email.data}`
      if (!wanted.has(key)) wanted.set(key, { ...w, email: email.data, name: shareName(w.name) })
    }
    const invited: HarnessGrant[] = [], revoked: HarnessGrant[] = []
    let next = this.grants.map(g => {
      if (g.machineId !== machineId || g.tab === null || g.revoked || wanted.has(`${g.agentId}\n${g.recipientEmail}`)) return g
      const gone = { ...g, revoked: true, pending: true }
      revoked.push(gone)
      return gone
    })
    for (const w of wanted.values()) {
      const previous = next.find(g => g.machineId === machineId && g.agentId === w.agentId && g.recipientEmail === w.email)
      if (previous && !previous.revoked && (previous.tab === null || (previous.tab === w.tab && previous.name === w.name
        && previous.engine === w.engine && Date.parse(previous.expiresAt) - this.now() > renewBefore
        && !(previous.publicationError !== null && (previous.failedAt ?? 0) <= retryFailedBefore)))) continue
      const grant = grantSchema.parse({ id: previous?.id ?? randomUUID(), machineId, agentId: w.agentId, recipientEmail: w.email,
        name: w.name, engine: w.engine, ownerPublicKey: w.ownerPublicKey, expiresAt,
        createdAt: previous?.createdAt ?? new Date(this.now()).toISOString(), pending: true, revoked: false, publicationError: null, tab: w.tab,
        // A roster lets its members watch; control is only ever given by a person, one invitation at a time.
        permission: 'read', mark: this.markKept(previous) })
      next = [...next.filter(g => g.id !== grant.id), grant]
      invited.push({ ...grant })
    }
    if (invited.length || revoked.length) this.save(next)
    return { invited, revoked }
  }
}
