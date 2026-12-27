import type { QuestionRow } from './screen.js'

/** The keys that open and leave an engine's view of questions queued while its turn goes on (#5520). */
export type QueuedKey = 'S-Left' | 'S-Right'

/** One step already matched to the user's answer by core. No pending answers or terminal identity. */
export type QuestionStep =
  | { kind: 'select'; row: QuestionRow }
  | { kind: 'multiple'; rows: QuestionRow[]; freeText?: { row: QuestionRow; text: string } }
  | { kind: 'text'; row: QuestionRow; text: string }
  | { kind: 'review'; key: string }
  | { kind: 'press'; key: QueuedKey }

export interface QuestionControlHost {
  key(key: string): Promise<boolean>
  text(text: string): Promise<boolean>
}
/** The call a dialog on the pane asks for, by the engine's id of it, and the record that tells of it. */
export interface AskedCall { transcriptPath: string; call: string }
/** Whether that call still stands: `over` only where the record says so. */
export type AskedStanding = 'open' | 'over' | 'unknown'
export interface EngineQuestionControl {
  /** Asked just before a step's first key. */
  standing(asked: AskedCall): Promise<AskedStanding>
  apply(step: QuestionStep, host: QuestionControlHost): Promise<boolean>
}
