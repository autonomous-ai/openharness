// The UI's one door to Rust.
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export type Screen = 'install' | 'sign_in' | 'chief_models'
export type Phase = 'offer' | 'working' | 'browser' | 'failed'
export interface View {
  screen: Screen
  phase: Phase
  lines: string[]
}
export type Action = 'retry' | 'sign_in' | 'later' | 'cancel'

export function view(): Promise<View | null> {
  return invoke<View | null>('view')
}

export function act(action: Action): Promise<void> {
  return invoke<void>('act', { action })
}

export function onView(listener: (view: View | null) => void): Promise<() => void> {
  return listen<View | null>('view', (event) => listener(event.payload))
}

export type Mind = 'talk' | 'ideas' | 'think'
export type Tested = 'passed' | 'https' | 'unreachable' | 'key' | 'model' | 'format'
/** A task on Harness's model, or on theirs: its address, its model, whether its key is on this computer (never the
 *  key), and how it does here. */
export interface Shown {
  own: boolean
  url?: string
  model?: string
  key?: boolean
  state?: 'down' | 'key' | 'waiting'
}
export type Models = Record<Mind, Shown>
export interface Fields {
  url: string
  model: string
  /** Left out, the CLI takes the key saved for that same address. */
  key?: string
}
export type ChiefAsk =
  | { verb: 'read' }
  | { verb: 'clear'; mind: Mind }
  | { verb: 'test' | 'set'; mind: Mind; fields: Fields }
export type ChiefAnswer =
  | Models
  | { test?: Tested; saved?: boolean }
  | { error: 'signed out' | 'no answer' | 'refused' }

/** Whether Chief models holds what was typed or an ask under way: the app's update waits for it. */
export function chiefHeld(held: boolean): Promise<void> {
  return invoke<void>('chief_held', { held }).catch(() => {})
}

/** Rust refuses an ask it does not take before anything runs: to the window that is no answer, as a run that gave
 *  none. */
export function chiefModels(ask: ChiefAsk): Promise<ChiefAnswer> {
  return invoke<ChiefAnswer>('chief_models', { ask }).catch((): ChiefAnswer => ({ error: 'no answer' }))
}
