/**
 * A page of what the person answered before (collect.ts), from whichever computer of theirs it lies on: read by the devices process there, and on its way in the
 * request their notices take, `notice_post` with `{"chief":{"past":…}}`, sealed, and answered only to another computer of the account that is pinned there.
 */
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { PACK_BYTES } from '../shared/share.js'
import type { PastAnswer } from '../types.js'
import type { Collect, PastPage } from './collect.js'

const pack = promisify(gzip), unpack = promisify(gunzip)
const ASK_MS = 15_000
/** It is asked for again so long while it is still being read: a computer with a year of sessions needs that for its first page. */
const WAIT_MS = 60_000
const LIMIT_MAX = 500
const OPEN_BYTES = 16 * 1024 * 1024

type Json = Record<string, unknown>
type Ask = Parameters<Collect['page']>[0]
const object = (value: unknown): Json => (value !== null && typeof value === 'object' ? value as Json : {})

/** What was asked for, where it is that. */
function askIn(value: unknown): Ask | null {
  const { before, limit } = object(value)
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > LIMIT_MAX) return null
  if (before === undefined) return { limit }
  return typeof before === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(before) && !Number.isNaN(Date.parse(before)) ? { limit, before } : null
}

function pageIn(value: unknown): PastPage | null {
  const { answers, more } = object(value)
  const isOne = (one: unknown): one is PastAnswer => ['agent', 'machine', 'project', 'at', 'said', 'began', 'words'].every((key) => typeof object(one)[key] === 'string')
  // One whose Harness is older gives none.
  const isTalk = (talk: unknown): boolean => talk === undefined || (Array.isArray(talk) && talk.every((one: unknown) => {
    const { from, message, at, text } = object(one)
    return (from === 'agent' || from === 'person') && typeof message === 'number' && typeof at === 'string' && typeof text === 'string'
  }))
  return Array.isArray(answers) && answers.every((one: unknown): one is PastAnswer => isOne(one) && isTalk(one.talk)) ? { answers, more: more === true } : null
}

export interface Pages {
  /** Null: that computer does not answer now, or reads for longer than anybody waits. */
  page(machine: string, ask: Ask): Promise<PastPage | null>
  /** Another computer's question. */
  heard(ask: unknown): Promise<Json>
  close(): void
}

export function openPages({ collect, self, ask, waitMs = WAIT_MS }: {
  collect: Collect
  self(): string
  ask(machine: string, payload: Json, timeoutMs: number): Promise<Json>
  waitMs?: number
}): Pages {
  let closed = false
  const there = async (machine: string, its: Ask): Promise<PastPage | 'reads' | null> => {
    try {
      const { ok, gz } = await ask(machine, { chief: { past: its } }, ASK_MS)
      if (typeof gz !== 'string') return ok === true && gz === undefined ? 'reads' : null
      return pageIn(JSON.parse((await unpack(Buffer.from(gz, 'base64'), { maxOutputLength: OPEN_BYTES })).toString('utf8')))
    } catch { return null }
  }
  return {
    async page(machine, its) {
      for (const until = performance.now() + waitMs; !closed;) {
        const page = machine === self() ? await collect.page(its) ?? 'reads' : await there(machine, its)
        if (closed) return null
        if (page !== 'reads') return page
        if (performance.now() > until) return null
      }
      return null
    },
    async heard(past) {
      const its = askIn(past)
      if (!its) return { ok: false, error: 'BAD_REQUEST' }
      for (let page = await collect.page(its); page && !closed;) {
        const gz = (await pack(JSON.stringify(page))).toString('base64'), middle = page.answers[page.answers.length >> 1]?.at ?? ''
        if (closed) return { ok: false }
        // Half as much where it packs badly. What came at the moment of the first left out is left out with it.
        const newer = page.answers.filter(({ at }) => at > middle)
        if (gz.length <= PACK_BYTES || !newer.length) return { ok: true, gz }
        page = { answers: newer, more: true }
      }
      return { ok: !closed }
    },
    close() { closed = true; collect.close() },
  }
}
