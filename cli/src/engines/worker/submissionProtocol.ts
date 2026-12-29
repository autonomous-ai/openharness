/** Private, stateless submission readings. A worker receives text, never a terminal handle or a lease. */
import type { BoxPictures, PromptSpan, SubmissionReading } from '../facets/submission.js'
import { record } from './protocol.js'
import { screenCapture } from './screenProtocol.js'

export const SUBMISSION_VERSION = 4
export const SUBMISSION_CAPABILITIES = 'engine_submission_capabilities'
/** The pane after a paste, against the prompt typed into it. */
export const SUBMISSION_READ = 'engine_submission_read'
/** A turn's prompt as the engine recorded it: where the typed text lies within it. */
export const SUBMISSION_ECHO = 'engine_submission_echo'
/** The same budget as a screen read: a verification waits on both, one after the other. */
export const SUBMISSION_WAIT_MS = 1_000
export const SUBMISSION_IN_FLIGHT = 8
export const SUBMISSION_QUEUED = 64
/** A prompt as typed or recorded. Larger than any message the apps send; beyond it nothing is read, and
 *  core decides as it does for any reading it could not get. The capture keeps the screen's bound. */
export const SUBMISSION_TEXT_BYTES = 1024 * 1024
/** An answer is at most seven facts or two offsets. */
export const SUBMISSION_REPLY_BYTES = 4 * 1024

export const submissionCapture = screenCapture

export function submissionText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= SUBMISSION_TEXT_BYTES && Buffer.byteLength(value) <= SUBMISSION_TEXT_BYTES
}

const DRAFTS = ['pending', 'clear', 'unreadable']
const BOXES = ['empty', 'own', 'maybe', 'other', 'unreadable']
const whole = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0
/** The pane's width, or null where it is not known. */
export const submissionColumns = (value: unknown): value is number | null => value === null || whole(value)
/** Numbers and a hash alone: no word of a box in their place. */
function boxPictures(value: unknown): value is BoxPictures {
  return record(value) && Object.keys(value).length === 2 && Array.isArray(value.marks) && value.marks.length <= 64 && value.marks.every(whole)
    && typeof value.rest === 'string' && /^(?:|[0-9a-f]{16})$/.test(value.rest)
}
export function submissionReading(value: unknown): value is SubmissionReading {
  // [exact] is there only when true (#6252): a worker from before it never says it, and its readings stay as they were.
  return record(value) && Object.keys(value).length === 5 + Number('exact' in value) + Number('unsure' in value) && typeof value.draft === 'boolean'
    && typeof value.composer === 'boolean' && DRAFTS.includes(value.nativeDraft as string)
    && BOXES.includes(value.box as string) && (!('exact' in value) || value.exact === true)
    && (!('unsure' in value) || value.unsure === 'hint' || value.unsure === 'label' || value.unsure === 'draft')
    && (value.pictures === null || boxPictures(value.pictures))
}

/** A span of the very text core sent: offsets inside it, in order, and nothing else. */
export function promptSpan(value: unknown, recorded: string): value is PromptSpan {
  return record(value) && Object.keys(value).length === 2 && Number.isInteger(value.start) && Number.isInteger(value.end)
    && (value.start as number) >= 0 && (value.start as number) <= (value.end as number) && (value.end as number) <= recorded.length
}
