import { chiefVisibleText, MAX_TURN_TEXT } from './chiefPassage.js'
import { z } from 'zod'
import { redactSecretsInText } from '../lib/redactSecrets.js'
import { maskSecrets } from '../lib/secretMask.js'
import { REFUSED, type ListenerHandler } from '../services/devicesListener.js'

const safe = z.string().refine(value => value.length <= 512 && !/Lamp_|@|\[(?:Harness\]|from |m[a-z0-9]{7} from )/i.test(value)
  && redactSecretsInText(value) === value && !maskSecrets(value).count)
const key = safe.regex(/^[a-zA-Z0-9_.:-]+$/)
const line = safe.regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]*$/u).refine(value =>
  !/<(?:system-reminder|hook_prompt|teammate-message|task-notification)\b|\b(?:bearer|password|passphrase|secret|token|api[ _-]?key|private key|account)\b/i.test(value))
const count = z.int().nonnegative()

// The authenticated connection supplies the machine and owner. No field here is a route or an action.
export const chiefSignal = z.strictObject({
  agent: key.max(128), session: key.max(200), engine: key.max(32), id: key.max(128),
  kind: z.enum(['request', 'progress', 'attempt', 'result', 'question', 'answered', 'end', 'purge', 'cancel']),
  at: count, text: z.string().max(MAX_TURN_TEXT), source:z.enum(['answer','summary','partial']).optional(), check: line.min(1).max(128).optional(),
  passed: count.optional(), failed: count.optional(), error: z.boolean().optional(), gap: z.boolean().optional(),
}).refine(e => e.kind === 'request' || e.kind === 'progress'
  ? !e.text || chiefVisibleText(e.text) === e.text
  : line.safeParse(e.text).success && !e.source)
export type ChiefSignal = z.infer<typeof chiefSignal>

const batch = z.strictObject({ type: z.literal('chiefSignal'), events: chiefSignal.array().min(1).max(16) })

export function chiefSignalHandler(receive: (events: ChiefSignal[]) => void): ListenerHandler {
  return {
    maxBytes: 64 * 1024, perSecond: 16,
    handle(message) {
      // Bound the work before the array parser visits every item in an oversized list.
      if (!Array.isArray(message.events) || message.events.length > 16) return REFUSED
      const parsed = batch.safeParse(message)
      if (!parsed.success) return REFUSED
      receive(parsed.data.events)
    },
  }
}
