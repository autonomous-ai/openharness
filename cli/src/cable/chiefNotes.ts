/**
 * What they said to an agent on LIVE in the moment in which Harness ended (devices/harness-pro/docs/live-talk.md): kept on this computer until Chief is there again, and taken
 * once. It is the person's own words, which the conversation of that agent and Chief's `talk.jsonl` have anyway.
 */
import { rmSync } from 'node:fs'
import { atomicWriteJson, jsonObject, readState } from '../lib/secureState.js'
import type { ChiefDeskDeps, Noted } from './chiefPro.js'

export const CHIEF_NOTES_FILE = 'chief-notes.json'
/** Said longer ago it is no more what they want. */
const OLD_MS = 10 * 60_000

const isNoted = (one: unknown): one is Noted => {
  const { note, endedAt } = (one ?? {}) as Record<string, unknown>, { id, text, to } = (note ?? {}) as Record<string, unknown>
  return typeof endedAt === 'number' && [id, text, to].every((each) => typeof each === 'string')
}

export const chiefNotes = (file: string): ChiefDeskDeps['notes'] => ({
  keep(notes) { atomicWriteJson(file, { notes }, 'cache') },
  take() {
    const read = readState(file, 'cache', (text) => { const { notes } = jsonObject(text); return Array.isArray(notes) ? notes.filter(isNoted) : [] })
    if (read.state === 'missing') return []
    rmSync(file, { force: true })
    return read.state === 'ok' ? read.value.filter(({ endedAt }) => Date.now() - endedAt < OLD_MS) : []
  },
})
