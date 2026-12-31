/**
 * Sentences that Chief says with no voice service (devices/harness-pro/docs/chief.md, "Behind the sign-in"): on 2026-12-29 the
 * relay refused every request for hours, and a person who tapped the light got no word and no sign. Each is made once while the
 * service works, and its sound kept on this computer. Said from there it is there at once, so it is when the service works too.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { inPlaceOf } from '../chief/standby.js'
import type { VoiceAccess } from '../chief/types.js'
import { errorKind } from '../lib/log.js'
import { atomicWriteFile } from '../lib/secureState.js'
import { CLIP_MAX_BYTES } from './chiefSpeech.js'

/** The time of the last local greeting, used once on upgrade to the account clock (services/devicesChief.ts). */
export const CHIEF_VOICE_FOLDER = 'chief-voice'
/** Behind the sign-in the server chooses the voice, and may choose another before this Harness knows of it. */
const FRESH_MS = 7 * 86_400_000

export interface KeptVoiceDeps {
  folder: string
  /** The voice service, null when this computer has none: it has said why. */
  voice(): Promise<VoiceAccess | null>
  /** The way to it is opened, for words that may follow within seconds. */
  opens?(): Promise<void>
  /** Which voice that is, to its last setting: another has sounds of its own. */
  voiceId(): Promise<string>
  /** Those sentences, first in the language they have, each exactly as it is said. */
  texts(): Promise<readonly string[]>
  log(line: string): void
}

export class KeptVoice {
  /** All of those are there, and until when. */
  private fresh?: { all: string; until: number }
  private making: Promise<void> | undefined

  constructor(private readonly deps: KeptVoiceDeps) {}

  /** The service is not even asked for a sentence that is kept. [its]: an agent's own voice, of which nothing is kept. */
  readonly voice: VoiceAccess = { opens: async () => this.deps.opens?.(), speak: (text, signal, its) => this.speak(text, signal, its) }

  private async *speak(text: string, signal: AbortSignal, its?: string): AsyncGenerator<Buffer> {
    const voiceId = await this.deps.voiceId(), other = inPlaceOf(text)
    const kept = its === undefined ? soundOf(this.file(text, voiceId)) ?? (other && soundOf(this.file(other, voiceId))) : undefined
    if (kept) return yield kept
    const voice = await this.deps.voice()
    if (!voice) throw Object.assign(new Error('this computer has no voice for Chief'), { code: 'NO_VOICE' })
    yield* voice.speak(text, signal, its)
    // It works: now is the time.
    void this.prepare()
  }

  /** A Pro with Chief greeted. */
  greeted(): void {
    mkdirSync(this.deps.folder, { recursive: true, mode: 0o700 })
    const now = new Date()
    utimesSync(this.deps.folder, now, now)
  }

  /** Makes those that are missing or a week old, one after another, until one fails. Never rejects. */
  prepare(): Promise<void> {
    return this.making ??= this.make().catch((error: unknown) => this.deps.log(`[chief] kept sentences · ${errorKind(error)}`)).finally(() => { this.making = undefined })
  }

  private async make(): Promise<void> {
    const [texts, voiceId] = await Promise.all([this.deps.texts(), this.deps.voiceId()])
    const all = [voiceId, ...texts].join('\n')
    if (this.fresh?.all === all && Date.now() < this.fresh.until) return
    const file = (text: string): string => this.file(text, voiceId)
    const old = texts.filter((text) => !(Date.now() - (found(file(text))?.mtimeMs ?? 0) < FRESH_MS))
    const voice = old.length > 0 ? await this.deps.voice() : null
    if (old.length > 0 && !voice) return
    mkdirSync(this.deps.folder, { recursive: true, mode: 0o700 })
    for (const text of old) {
      const parts: Buffer[] = []
      for await (const part of voice!.speak(text, AbortSignal.timeout(30_000))) parts.push(part)
      atomicWriteFile(file(text), Buffer.concat(parts), 'cache')
    }
    const files = new Set(texts.map(file))
    for (const name of readdirSync(this.deps.folder)) if (!files.has(join(this.deps.folder, name))) rmSync(join(this.deps.folder, name), { force: true })
    this.fresh = { all, until: Date.now() + FRESH_MS / 7 }
    if (old.length > 0) this.deps.log(`[chief] kept sentences · ${old.length} of ${texts.length}`)
  }

  private file(text: string, voiceId: string): string {
    return join(this.deps.folder, `${createHash('sha256').update(`${voiceId}\n${text}`).digest('hex').slice(0, 24)}.pcm`)
  }
}

function soundOf(file: string): Buffer | undefined {
  if (!found(file)) return undefined
  try { return readFileSync(file) } catch { return undefined }
}

/** It, when it can be a sound. */
function found(path: string): { mtimeMs: number } | undefined {
  const file = statSync(path, { throwIfNoEntry: false })
  return file?.isFile() && file.size > 0 && file.size <= CLIP_MAX_BYTES ? file : undefined
}
