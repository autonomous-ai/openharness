// NVIDIA's hosted Parakeet: the voice route's fallback when Deepgram answers a heard dial clip with no words (#5574).
// One gRPC call per clip, paid on NVIDIA_API_KEY: Recognize or StreamingRecognize, as the model's row says. It never
// logs (the route writes the fallback line), never throws, and its result never carries the key or an error's words:
// only the gRPC status name, or a fixed one for a failure before the call (AUDIO, CLIENT) or in reading its answer
// (RESPONSE).

import * as grpc from '@grpc/grpc-js'
import { env } from '../config/env.js'
import { loadRivaAsr } from './rivaAsr.js'
import { wavPcm } from './wav.js'

export const PARAKEET_ADDRESS = 'grpc.nvcf.nvidia.com:443'
/**
 * A call's deadline grows with its clip, one rule for both calls (#5574). On 12-17 NVIDIA's vi stream took 0.7-1.4 s
 * for a 3.6 s clip, 3.2 s for 18.7 s, 4.0 s for 28 s and 7.2-7.7 s for 55.9 s, which a fixed 5 s timed out twice; the
 * European unary call took 2-3 s for 54 s. 5 s plus 250 ms a second of audio gives the route's longest clip, 60 s,
 * 20 s. Every one of those calls ran on a fresh process and TLS connection, a cold channel: of about 20, on short and
 * long clips, all answered in 0.7-3.2 s plus the growth with the clip, and one en call took 8.9 s, a one-off. A call
 * past its deadline falls through to Deepgram, so the base stays 5 s rather than lengthening every failing wait.
 */
export const PARAKEET_DEADLINE_MS = 5_000
export const PARAKEET_DEADLINE_MS_PER_SECOND = 250
/** A fallback is rare and comes after long quiet, and a NAT may drop an idle connection well before grpc-js's 30 min. */
const PARAKEET_IDLE_MS = 5 * 60_000
/** A streamed clip goes up in messages of at most this many bytes: a 60 s clip at 16 kHz is about 60 of them. */
const PARAKEET_CHUNK_BYTES = 32 * 1024

/** Each hosted function serves only one of Riva's two calls. */
export type ParakeetCall = 'streaming' | 'unary'

/**
 * One row per hosted model, with the call it serves and the Riva `language_code` it takes for each dial language:
 * - parakeet-ctc-0.6b-vi: https://build.nvidia.com/nvidia/parakeet-ctc-0_6b-vi/api
 * - parakeet-tdt-0.6b: https://build.nvidia.com/nvidia/parakeet-tdt-0_6b/api
 * The calls and codes are from real calls on 12-17 (#5574): the vi function answers unary Recognize with
 * INVALID_ARGUMENT for every code and serves only StreamingRecognize, with `vi-VN` (`vi` is refused). The European
 * function serves only unary Recognize and refuses `en-US` (INVALID_ARGUMENT, or no answer), while `en` works; de, fr,
 * es and it work short or with a region, so all take the short code. A wrong id shows `status=NOT_FOUND` on the route's
 * fallback line, and a refused code `INVALID_ARGUMENT`. Japanese has no hosted model, so no row.
 */
export const PARAKEET_MODELS: ReadonlyArray<{
  model: string
  functionId: string
  call: ParakeetCall
  languageCodes: Readonly<Record<string, string>>
}> = [
  { model: 'parakeet-ctc-0.6b-vi', functionId: 'f3dff2bb-99f9-403d-a5f1-f574a757deb0', call: 'streaming', languageCodes: { vi: 'vi-VN' } },
  {
    model: 'parakeet-tdt-0.6b',
    functionId: '2b940e91-a70e-4483-a958-d50408b96589',
    call: 'unary',
    languageCodes: { en: 'en', de: 'de', fr: 'fr', es: 'es', it: 'it' },
  },
]

export interface ParakeetRoute { model: string; functionId: string; languageCode: string; call: ParakeetCall }

/** The model that serves the dial's `lang`. Own keys only, so a `lang` such as `constructor` finds no row. */
export function parakeetModel(lang: string): ParakeetRoute | undefined {
  for (const { model, functionId, call, languageCodes } of PARAKEET_MODELS) {
    if (Object.hasOwn(languageCodes, lang)) return { model, functionId, languageCode: languageCodes[lang]!, call }
  }
  return undefined
}

/** The key, read at call time and trimmed: a secret set with its newline would be an illegal header on every call. */
export function nvidiaKey(): string | undefined {
  return env.NVIDIA_API_KEY?.trim() || undefined
}

/** Whether an empty answer in `lang` can be tried again by Parakeet: a row and a key. */
export function parakeetFallback(lang: string): boolean {
  return parakeetModel(lang) !== undefined && nvidiaKey() !== undefined
}

export type ParakeetOutcome = 'text' | 'empty' | 'timeout' | 'failed'
export interface ParakeetResult { transcript: string; outcome: ParakeetOutcome; ms: number; status?: string }
export type ParakeetTranscriber = (audio: Buffer, lang: string) => Promise<ParakeetResult>

type Result = { alternatives: Array<{ transcript: string }> }
interface RecognizeResponse { results: Result[] }
interface StreamingRecognizeResponse { results: Array<Result & { is_final: boolean }> }
interface RivaClient {
  Recognize(
    request: unknown,
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    done: (error: grpc.ServiceError | null, response?: RecognizeResponse) => void,
  ): void
  StreamingRecognize(metadata: grpc.Metadata, options: grpc.CallOptions): grpc.ClientDuplexStream<unknown, StreamingRecognizeResponse>
}

/** Every result's first alternative, trimmed, the empty ones dropped: a long clip comes back as one result per pause. */
function words(results: Result[]): string {
  return results.map((result) => result.alternatives[0]?.transcript.trim() ?? '').filter(Boolean).join(' ')
}

function answered(transcript: string, ms: number): ParakeetResult {
  return transcript ? { transcript, outcome: 'text', ms } : { transcript: '', outcome: 'empty', ms }
}

const unreadable = (ms: number): ParakeetResult => ({ transcript: '', outcome: 'failed', ms, status: 'RESPONSE' })

/** Only the status name: an error's details can echo the request, the key included. */
function failure(error: grpc.ServiceError, ms: number): ParakeetResult {
  if (error.code === grpc.status.DEADLINE_EXCEEDED) return { transcript: '', outcome: 'timeout', ms }
  const status: unknown = grpc.status[error.code]
  return typeof status === 'string' ? { transcript: '', outcome: 'failed', ms, status } : { transcript: '', outcome: 'failed', ms }
}

export function createParakeet(target: {
  address: string
  credentials: () => grpc.ChannelCredentials
  /** A call's deadline: this, plus `deadlineMsPerSecond` for each second of its clip. */
  deadlineMs: number
  deadlineMsPerSecond: number
}): ParakeetTranscriber {
  // The client, its credentials included, is made on the first call that sends and reused after: one channel per
  // backend process, and nothing of it made at import, where a throw would stop the voice routes from loading.
  let client: RivaClient | undefined
  return async (audio, lang) => {
    const route = parakeetModel(lang)
    const key = nvidiaKey()
    if (!route || !key) return { transcript: '', outcome: 'failed', ms: 0 }
    const wav = wavPcm(audio)
    if (!wav) return { transcript: '', outcome: 'failed', ms: 0, status: 'AUDIO' }
    const started = performance.now()
    const ms = () => Math.round(performance.now() - started)
    return new Promise<ParakeetResult>((resolve) => {
      try {
        client ??= new (loadRivaAsr())(target.address, target.credentials(), {
          'grpc.client_idle_timeout_ms': PARAKEET_IDLE_MS,
        }) as unknown as RivaClient
        const metadata = new grpc.Metadata()
        metadata.set('function-id', route.functionId)
        metadata.set('authorization', `Bearer ${key}`)
        const seconds = wav.pcm.length / 2 / wav.sampleRate // 2 bytes a sample: 16-bit mono
        const options = { deadline: Date.now() + target.deadlineMs + Math.round(target.deadlineMsPerSecond * seconds) }
        const config = {
          encoding: 'LINEAR_PCM',
          sample_rate_hertz: wav.sampleRate,
          language_code: route.languageCode,
          max_alternatives: 1,
          enable_automatic_punctuation: true,
          audio_channel_count: 1,
        }
        if (route.call === 'unary') {
          client.Recognize({ config, audio: wav.pcm }, metadata, options, (error, response) => {
            // Called on its own tick, so a throw here would be uncaught: it would end the process, not this call.
            try {
              if (error) return resolve(failure(error, ms()))
              resolve(answered(response ? words(response.results) : '', ms()))
            } catch {
              resolve(unreadable(ms()))
            }
          })
          return
        }
        // The same config and deadline as unary; interim results off, so only final ones are sent, and the end of
        // the stream is the whole answer.
        const call = client.StreamingRecognize(metadata, options)
        const finals: Result[] = []
        // Its handlers run on grpc-js's ticks, so a throw there would be uncaught. One that cannot read the answer
        // cancels the call, which would otherwise run on to its deadline. The first resolve wins: the error a cancel
        // brings changes nothing.
        const guarded = <A extends unknown[]>(read: (...args: A) => void) => (...args: A) => {
          try {
            read(...args)
          } catch {
            resolve(unreadable(ms()))
            call.cancel()
          }
        }
        call.on('data', guarded((response: StreamingRecognizeResponse) => {
          finals.push(...response.results.filter((result) => result.is_final))
        }))
        call.on('end', guarded(() => resolve(answered(words(finals), ms()))))
        // Every failure, the deadline and a cancel included, ends here; grpc-js has then closed the call.
        call.on('error', (error: grpc.ServiceError) => resolve(failure(error, ms())))
        call.write({ streaming_config: { config, interim_results: false } })
        for (let at = 0; at < wav.pcm.length; at += PARAKEET_CHUNK_BYTES) {
          call.write({ audio_content: wav.pcm.subarray(at, at + PARAKEET_CHUNK_BYTES) })
        }
        call.end()
      } catch {
        // A client that cannot be made (protos missing from the build, no TLS, a bad target) or a key grpc-js will not
        // send is a failed fallback, not a 500. A fixed status: grpc-js's message for a bad header quotes the key.
        resolve({ transcript: '', outcome: 'failed', ms: ms(), status: 'CLIENT' })
      }
    })
  }
}

export const transcribeWithParakeet: ParakeetTranscriber = createParakeet({
  address: PARAKEET_ADDRESS,
  credentials: () => grpc.credentials.createSsl(),
  deadlineMs: PARAKEET_DEADLINE_MS,
  deadlineMsPerSecond: PARAKEET_DEADLINE_MS_PER_SECOND,
})
