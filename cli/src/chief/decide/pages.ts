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
  return Array.isArray(answers) && answers.every(isOne) ? { answers, more: more === true } : null
}

export interface Pages {
  /** Null: that computer does not answer now, or still reads. */
  page(machine: string, ask: Ask): Promise<PastPage | null>
  /** Another computer's question. */
  heard(ask: unknown): Promise<Json>
  close(): void
}

export function openPages({ collect, self, ask }: { collect: Collect; self(): string; ask(machine: string, payload: Json, timeoutMs: number): Promise<Json> }): Pages {
  return {
    async page(machine, its) {
      if (machine === self()) return collect.page(its)
      try {
        const { gz } = await ask(machine, { chief: { past: its } }, ASK_MS)
        return typeof gz === 'string' ? pageIn(JSON.parse((await unpack(Buffer.from(gz, 'base64'), { maxOutputLength: OPEN_BYTES })).toString('utf8'))) : null
      } catch { return null }
    },
    async heard(past) {
      const its = askIn(past)
      if (!its) return { ok: false, error: 'BAD_REQUEST' }
      for (let page = await collect.page(its); page;) {
        const gz = (await pack(JSON.stringify(page))).toString('base64'), middle = page.answers[page.answers.length >> 1]?.at ?? ''
        // Half as much where it packs badly. What came at the moment of the first left out is left out with it.
        const newer = page.answers.filter(({ at }) => at > middle)
        if (gz.length <= PACK_BYTES || !newer.length) return { ok: true, gz }
        page = { answers: newer, more: true }
      }
      return { ok: true }
    },
    close: () => collect.close(),
  }
}
