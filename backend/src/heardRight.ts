/**
 * Whether a voice note is heard right with the words it is likely to hold (devices/harness-pro/docs/chief.md, "Heard
 * right"): sentences with an office under them go to Deepgram as a dial's do (lib/deepgramLive.ts), each twice, the same
 * sound without the words and with them.
 *
 *   DEEPGRAM_API_KEY=<secret> npm run -s voice:heard -- <folder> [--lang en] [--snr 10]
 *
 * The folder holds 16 kHz mono WAVs. One whose name begins with a number ("07-anna.wav") says that line of sentences.txt, and
 * is scored by it; terms.txt has the words, the likeliest first. Both are the folder's own, else those of heardRight/.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { openDeepgramLive } from './lib/deepgramLive.js'
import { checkedTerms } from './lib/voiceTerms.js'

const RATE = 16_000
const CHUNK_MS = 100
/** Recordings under way at a time, two streams each: ninety of four seconds take well under a minute. */
const AT_ONCE = 10
/** A microphone is open before they speak and after. */
const BEFORE = 0.3 * RATE
const AFTER = 0.5 * RATE

/** The samples of a 16 kHz mono WAV of 16 bits, whatever chunks stand before them. */
export function samplesOf(wav: Buffer): Int16Array | undefined {
  if (wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE') return undefined
  for (let at = 12; at + 8 <= wav.length;) {
    const id = wav.toString('latin1', at, at + 4), size = wav.readUInt32LE(at + 4), body = wav.subarray(at + 8, at + 8 + size)
    if (id === 'fmt ' && (body.readUInt16LE(0) !== 1 || body.readUInt16LE(2) !== 1 || body.readUInt32LE(4) !== RATE || body.readUInt16LE(14) !== 16)) return undefined
    if (id === 'data') return Int16Array.from({ length: body.length >> 1 }, (_, i) => body.readInt16LE(i * 2))
    at += 8 + size + (size & 1)
  }
  return undefined
}

const levelOf = (samples: Float64Array): number => Math.sqrt(samples.reduce((sum, one) => sum + one * one, 0) / Math.max(1, samples.length))
/** [samples] at a level of 1. */
const even = (samples: Float64Array): Float64Array => { const level = levelOf(samples) || 1; return samples.map((one) => one / level) }

/** [speech] with an office [snr] dB under it: the air, keys, and others who talk further off, backwards, so that no word of
 *  theirs is heard as one of the person's. The same for the same [seed]. */
export function inAnOffice(speech: Int16Array, others: readonly Int16Array[], snr: number, seed: number): Int16Array {
  let state = seed
  const random = (): number => (state = (state * 1_664_525 + 1_013_904_223) % 2 ** 32) / 2 ** 32
  const air = new Float64Array(speech.length), keys = new Float64Array(speech.length), talk = new Float64Array(speech.length)
  for (let i = 1; i < air.length; i++) air[i] = air[i - 1]! * 0.99 + random() - 0.5
  for (let at = 0; at < keys.length; at += Math.round((0.1 + random() * 0.4) * RATE)) {
    for (let i = 0; i < 160 && at + i < keys.length; i++) keys[at + i] = (random() - 0.5) * Math.exp(-i / 40)
  }
  for (const other of others) {
    let from = Math.floor(random() * other.length)
    for (let i = 0; i < talk.length; i++, from = (from || other.length) - 1) talk[i]! += other[from]!
  }
  const keyed = even(keys), talked = even(talk)
  const noise = even(even(air).map((one, i) => one + keyed[i]! / 2 + talked[i]!))
  // The voice is as loud as its louder half: the quiet between words is none of it.
  const frames = Float64Array.from({ length: Math.floor(speech.length / 320) }, (_, i) => levelOf(Float64Array.from(speech.subarray(i * 320, i * 320 + 320)))).sort()
  const gain = levelOf(frames.subarray(frames.length >> 1)) / 10 ** (snr / 20)
  return speech.map((one, i) => Math.max(-32_768, Math.min(32_767, Math.round(one + noise[i]! * gain))))
}

const wordsOf = (text: string): string[] => text.normalize('NFC').toLowerCase().split(/[^\p{L}\p{M}\p{N}'’]+/u).filter(Boolean)
const holds = (text: string, term: string): boolean => ` ${wordsOf(text).join(' ')} `.includes(` ${wordsOf(term).join(' ')} `)

/** A word missed or too many, and one taken for another: a little more, so that of two ways to lay the texts side by side the
 *  one with more of the words alike is taken. */
const GONE = 1_000
const OTHER = 1_001

/** [text] beside what was [said]: how many words came out otherwise, not at all or too many, and which of those heard. */
export function compared(said: string, text: string): { words: number; errors: number; wrong: number[]; heard: string[] } {
  const a = wordsOf(said), b = wordsOf(text)
  const cost = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i + j) * GONE))
  const paired = (i: number, j: number): number => cost[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : OTHER)
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) cost[i]![j] = Math.min(cost[i - 1]![j]! + GONE, cost[i]![j - 1]! + GONE, paired(i, j))
  const wrong: number[] = []
  for (let i = a.length, j = b.length; j > 0;) {
    if (i > 0 && cost[i]![j] === paired(i, j)) { if (a[--i] !== b[--j]) wrong.unshift(j) }
    else if (i > 0 && cost[i]![j] === cost[i - 1]![j]! + GONE) i--
    else wrong.unshift(--j)
  }
  return { words: a.length, errors: Math.floor(cost[a.length]![b.length]! / GONE), wrong, heard: b }
}

interface Heard { text: string; unsure: string[]; failure?: string }
interface Options { apiKey: string; lang: string; snr: number; /** For its tests: a stand-in for Deepgram, and no waiting. */ url?: string; chunkMs?: number }

/** One stream, at the pace it is spoken. */
function hear(samples: Int16Array, terms: string[], { apiKey, lang, url, chunkMs = CHUNK_MS }: Options): Promise<Heard> {
  return new Promise((resolve) => {
    const pcm = Buffer.from(samples.buffer), bytes = RATE * 2 * CHUNK_MS / 1_000
    const speak = async (): Promise<void> => {
      if (terms.length) live.expect(terms)
      for (let at = 0; at < pcm.length; at += bytes) { live.send(pcm.subarray(at, at + bytes)); await sleep(chunkMs) }
      live.finalize()
    }
    const live = openDeepgramLive({ apiKey, lang, sr: RATE, url, terms: true }, {
      open: () => void speak(), result: () => {}, done: ({ text, unsure = [] }) => resolve({ text, unsure }),
      failed: (code, detail) => resolve({ text: '', unsure: [], failure: `${code} (${detail})` }),
    })
  })
}

/** Hears every recording of [folder] both ways and [print]s what came of it. False when nothing was heard at all. */
export async function measure(folder: string, options: Options, print: (line: string) => void): Promise<boolean> {
  const linesOf = (name: string): string[] => {
    const own = join(folder, name)
    return readFileSync(existsSync(own) ? own : fileURLToPath(new URL(`./heardRight/${name}`, import.meta.url)), 'utf8').split('\n').map((line) => line.trim())
  }
  const sentences = linesOf('sentences.txt'), terms = checkedTerms(linesOf('terms.txt')) ?? []
  const recordings = readdirSync(folder).filter((name) => /\.wav$/i.test(name)).sort().flatMap((name) => {
    const samples = samplesOf(readFileSync(join(folder, name)))
    if (!samples) print(`${name} is no 16 kHz mono WAV of 16 bits: left out.`)
    return samples ? [{ name, samples, said: sentences[Number(/^\d+/.exec(name)?.[0]) - 1] }] : []
  })
  const ways = ['without', 'with'] as const
  const heard = recordings.map(() => ({}) as Record<(typeof ways)[number], Heard>)
  let next = 0
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let at = next++; at < recordings.length; at = next++) {
      const spoken = new Int16Array(BEFORE + recordings[at]!.samples.length + AFTER)
      spoken.set(recordings[at]!.samples, BEFORE)
      const others = [1, 2, 3].map((n) => recordings[(at + n * 7) % recordings.length]!).filter((other) => other !== recordings[at]).map(({ samples }) => samples)
      const sound = inAnOffice(spoken, others, options.snr, at)
      const [without, withThem] = await Promise.all([hear(sound, [], options), hear(sound, terms, options)])
      heard[at] = { without, with: withThem }
    }
  }))

  const count = { words: 0, errors: 0, said: 0, missed: 0, extra: 0, wrong: 0, wrongDoubted: 0, right: 0, rightDoubted: 0 }
  const counts = { without: { ...count }, with: { ...count } }
  recordings.forEach(({ name, said }, at) => {
    print('')
    print(name)
    if (said) print(`  said     ${said}`)
    for (const way of ways) {
      const { text, unsure, failure } = heard[at]![way], sum = counts[way]
      print(`  ${way.padEnd(7)}  ${failure ? `not heard: ${failure}` : text}${unsure.length ? `  · doubts ${unsure.join(', ')}` : ''}`)
      if (!said || failure) continue
      const { words, errors, wrong, heard: made } = compared(said, text), doubted = new Set(unsure.flatMap(wordsOf))
      sum.words += words
      sum.errors += errors
      for (const term of terms) {
        if (holds(said, term)) { sum.said++; if (!holds(text, term)) sum.missed++ } else if (holds(text, term)) sum.extra++
      }
      made.forEach((word, i) => {
        const kind = wrong.includes(i) ? 'wrong' : 'right'
        sum[kind]++
        if (doubted.has(word)) sum[`${kind}Doubted`]++
      })
    }
  })
  print('')
  print(`${recordings.length} recordings, ${options.lang}, an office ${options.snr} dB under the voice, ${terms.length} terms`)
  const row = (...cells: string[]): void => print(cells.map((cell, i) => cell.padEnd([9, 14, 15, 20, 29, 0][i]!)).join('').trimEnd())
  row('', 'words wrong', 'terms missed', 'terms nobody said', 'of the wrong ones, doubted', 'of the right ones, doubted')
  for (const way of ways) {
    const sum = counts[way]
    row(way, `${sum.errors} of ${sum.words}`, `${sum.missed} of ${sum.said}`, `${sum.extra}`, `${sum.wrongDoubted} of ${sum.wrong}`, `${sum.rightDoubted} of ${sum.right}`)
  }
  return heard.some(({ without, with: withThem }) => !without.failure || !withThem.failure)
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { lang: { type: 'string', default: 'en' }, snr: { type: 'string', default: '10' } } })
  const apiKey = process.env.DEEPGRAM_API_KEY, [folder] = positionals, snr = Number(values.snr)
  if (!apiKey || !folder || !Number.isFinite(snr)) throw new Error('DEEPGRAM_API_KEY=<secret> npm run -s voice:heard -- <folder of 16 kHz WAVs> [--lang en] [--snr 10]')
  if (!await measure(folder, { apiKey, lang: values.lang, snr }, console.log)) process.exitCode = 1
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()
