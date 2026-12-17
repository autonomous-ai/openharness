import type { RawData } from 'ws'
import { metrics } from './metrics.js'

/** Every socket that reads JSON text frames: a bounded label set. */
export type FrameSocket = 'web' | 'device' | 'manager' | 'adapter' | 'agent-messages' | 'observer'

/**
 * A text frame from a socket, as its handler reads it: a plain object, or null.
 *
 * Every handler reads fields (`frame.type`, `frame.t`) right after parsing, most of them outside any catch, so a frame
 * that parses to null, a number, a string or an array is dropped here exactly like one that doesn't parse. Each drop is
 * counted by socket kind only, never by what the frame carried.
 */
export function parseFrame<T extends object = Record<string, unknown>>(raw: RawData, socket: FrameSocket): T | null {
  try {
    const value: unknown = JSON.parse(raw.toString())
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as T
  } catch { /* counted below, as a frame that is not an object */ }
  metrics.frameDropped(socket)
  return null
}
