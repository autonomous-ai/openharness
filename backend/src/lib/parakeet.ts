// NVIDIA's hosted Parakeet: the voice route's fallback when Deepgram answers a heard dial clip with no words (#5574).
// One gRPC Recognize call per clip, paid on NVIDIA_API_KEY. It never logs (the route writes the fallback line), never
// throws, and its result never carries the key or an error's words: only the gRPC status name.

import * as grpc from '@grpc/grpc-js'
import { env } from '../config/env.js'
import { loadRivaAsr } from './rivaAsr.js'
import { wavPcm } from './wav.js'

export const PARAKEET_ADDRESS = 'grpc.nvcf.nvidia.com:443'
export const PARAKEET_DEADLINE_MS = 5_000

/**
 * One row per hosted model, with the Riva `language_code` it takes for each dial language it serves:
 * - parakeet-ctc-0.6b-vi: https://build.nvidia.com/nvidia/parakeet-ctc-0_6b-vi/api
 * - parakeet-tdt-0.6b: https://build.nvidia.com/nvidia/parakeet-tdt-0_6b/api
 * The function ids and codes were read from those pages, not from a call. A wrong id shows `status=NOT_FOUND` on the
 * route's fallback line, and a refused code `INVALID_ARGUMENT`. Japanese has no hosted model, so no row.
 */
export const PARAKEET_MODELS: ReadonlyArray<{ model: string; functionId: string; languageCodes: Readonly<Record<string, string>> }> = [
  { model: 'parakeet-ctc-0.6b-vi', functionId: 'f3dff2bb-99f9-403d-a5f1-f574a757deb0', languageCodes: { vi: 'vi-VN' } },
  {
    model: 'parakeet-tdt-0.6b',
    functionId: '2b940e91-a70e-4483-a958-d50408b96589',
    languageCodes: { en: 'en-US', de: 'de-DE', fr: 'fr-FR', es: 'es-ES', it: 'it-IT' },
  },
]

export interface ParakeetRoute { model: string; functionId: string; languageCode: string }

/** The model that serves the dial's `lang`. Own keys only, so a `lang` such as `constructor` finds no row. */
export function parakeetModel(lang: string): ParakeetRoute | undefined {
  for (const { model, functionId, languageCodes } of PARAKEET_MODELS) {
    if (Object.hasOwn(languageCodes, lang)) return { model, functionId, languageCode: languageCodes[lang]! }
  }
  return undefined
}

/** Whether an empty answer in `lang` can be tried again by Parakeet: a row and a key. Read at call time. */
export function parakeetFallback(lang: string): boolean {
  return parakeetModel(lang) !== undefined && Boolean(env.NVIDIA_API_KEY)
}

export type ParakeetOutcome = 'text' | 'empty' | 'timeout' | 'failed'
export interface ParakeetResult { transcript: string; outcome: ParakeetOutcome; ms: number; status?: string }
export type ParakeetTranscriber = (audio: Buffer, lang: string) => Promise<ParakeetResult>

interface RecognizeResponse { results: Array<{ alternatives: Array<{ transcript: string }> }> }
type Recognize = (
  request: unknown,
  metadata: grpc.Metadata,
  options: grpc.CallOptions,
  done: (error: grpc.ServiceError | null, response?: RecognizeResponse) => void,
) => void

/** Every result's first alternative, trimmed, the empty ones dropped: a long clip comes back as one result per pause. */
function words(response: RecognizeResponse): string {
  return response.results.map((result) => result.alternatives[0]?.transcript.trim() ?? '').filter(Boolean).join(' ')
}

/** Only the status name: an error's details can echo the request, the key included. */
function failure(error: grpc.ServiceError, ms: number): ParakeetResult {
  if (error.code === grpc.status.DEADLINE_EXCEEDED) return { transcript: '', outcome: 'timeout', ms }
  const status: unknown = grpc.status[error.code]
  return typeof status === 'string' ? { transcript: '', outcome: 'failed', ms, status } : { transcript: '', outcome: 'failed', ms }
}

export function createParakeet(target: { address: string; credentials: grpc.ChannelCredentials; deadlineMs: number }): ParakeetTranscriber {
  // The client is made on the first call that sends and reused after: one channel per backend process.
  let recognize: Recognize | undefined
  return async (audio, lang) => {
    const route = parakeetModel(lang)
    const key = env.NVIDIA_API_KEY
    const wav = wavPcm(audio)
    if (!route || !key || !wav) return { transcript: '', outcome: 'failed', ms: 0 }
    const started = performance.now()
    const ms = () => Math.round(performance.now() - started)
    return new Promise<ParakeetResult>((resolve) => {
      try {
        if (!recognize) {
          const client = new (loadRivaAsr())(target.address, target.credentials)
          recognize = (client.Recognize as Recognize).bind(client)
        }
        const metadata = new grpc.Metadata()
        metadata.set('function-id', route.functionId)
        metadata.set('authorization', `Bearer ${key}`)
        const request = {
          config: {
            encoding: 'LINEAR_PCM',
            sample_rate_hertz: wav.sampleRate,
            language_code: route.languageCode,
            max_alternatives: 1,
            enable_automatic_punctuation: true,
            audio_channel_count: 1,
          },
          audio: wav.pcm,
        }
        recognize(request, metadata, { deadline: Date.now() + target.deadlineMs }, (error, response) => {
          if (error) return resolve(failure(error, ms()))
          const transcript = response ? words(response) : ''
          resolve(transcript ? { transcript, outcome: 'text', ms: ms() } : { transcript: '', outcome: 'empty', ms: ms() })
        })
      } catch {
        // A client that cannot be made (protos missing from the build, a bad target) is a failed fallback, not a 500.
        resolve({ transcript: '', outcome: 'failed', ms: ms() })
      }
    })
  }
}

export const transcribeWithParakeet: ParakeetTranscriber = createParakeet({
  address: PARAKEET_ADDRESS,
  credentials: grpc.credentials.createSsl(),
  deadlineMs: PARAKEET_DEADLINE_MS,
})
