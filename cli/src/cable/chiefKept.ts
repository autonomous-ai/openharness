/**
 * Sentences that Chief says with no voice service (devices/harness-pro/docs/chief.md, "Behind the sign-in"): on 2026-12-29 the
 * relay refused every request for hours, and a person who tapped the light got no word and no sign. Each is made once while the
 * service works, and its sound kept on this computer. Said from there it is there at once, so it is when the service works too.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { VoiceAccess } from '../chief/types.js'
import { errorKind } from '../lib/log.js'
import { atomicWriteFile } from '../lib/secureState.js'
import { CLIP_MAX_BYTES } from './chiefSpeech.js'

export const CHIEF_VOICE_FOLDER = 'chief-voice'
/** The service chooses the voice, and may choose another. */
const FRESH_MS = 7 * 86_400_000

export interface KeptVoiceDeps {
  folder: string
  /** The voice service, null when this computer has none: it has said why. */
  voice(): Promise<VoiceAccess | null>
  /** Those sentences in the language they have, each exactly as it is said. */
  texts(): Promise<readonly string[]>
  log(line: string): void
}

export class KeptVoice {
  /** Until when all of them are there. */
  private freshUntil = 0
  private making: Promise<void> | undefined

  constructor(private readonly deps: KeptVoiceDeps) {}

  /** The service is not even asked for a sentence that is kept. */
  readonly voice: VoiceAccess = { speak: (text, signal) => this.speak(text, signal) }

  private async *speak(text: string, signal: AbortSignal): AsyncGenerator<Buffer> {
    const kept = this.soundOf(text)
    if (kept) return yield kept
    const voice = await this.deps.voice()
    if (!voice) throw Object.assign(new Error('this computer has no voice for Chief'), { code: 'NO_VOICE' })
    yield* voice.speak(text, signal)
    // It works: now is the time.
    void this.prepare()
  }

  /** Makes those that are missing or a week old, one after another, until one fails. Never rejects. */
  prepare(): Promise<void> {
    if (Date.now() < this.freshUntil) return Promise.resolve()
    return this.making ??= this.make().catch((error: unknown) => this.deps.log(`[chief] kept sentences · ${errorKind(error)}`)).finally(() => { this.making = undefined })
  }

  private async make(): Promise<void> {
    const texts = await this.deps.texts()
    const old = texts.filter((text) => !(Date.now() - (this.found(text)?.mtimeMs ?? 0) < FRESH_MS))
    const voice = old.length > 0 ? await this.deps.voice() : null
    if (old.length > 0 && !voice) return
    mkdirSync(this.deps.folder, { recursive: true, mode: 0o700 })
    for (const text of old) {
      const parts: Buffer[] = []
      for await (const part of voice!.speak(text, AbortSignal.timeout(30_000))) parts.push(part)
      atomicWriteFile(this.file(text), Buffer.concat(parts), 'cache')
    }
    const names = new Set(texts.map((text) => this.name(text)))
    for (const name of readdirSync(this.deps.folder)) if (!names.has(name)) rmSync(join(this.deps.folder, name), { force: true })
    this.freshUntil = Date.now() + FRESH_MS / 7
    if (old.length > 0) this.deps.log(`[chief] kept sentences · ${old.length} of ${texts.length}`)
  }

  private soundOf(text: string): Buffer | undefined {
    if (!this.found(text)) return undefined
    try { return readFileSync(this.file(text)) } catch { return undefined }
  }

  /** The file of it, when that can be a sound. */
  private found(text: string): { mtimeMs: number } | undefined {
    const file = statSync(this.file(text), { throwIfNoEntry: false })
    return file?.isFile() && file.size > 0 && file.size <= CLIP_MAX_BYTES ? file : undefined
  }

  private file(text: string): string { return join(this.deps.folder, this.name(text)) }
  private name(text: string): string { return `${createHash('sha256').update(text).digest('hex').slice(0, 24)}.pcm` }
}
