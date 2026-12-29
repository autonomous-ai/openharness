// Harness's own reader for each kind a waiting screen reads as (#5625), run on the captures a ledger names. The check
// trusts a screen only when the reader the product runs reads its capture, so this calls those readers and nothing of
// its own.
import { readFileSync } from 'node:fs'
import * as quotaStops from '../../cable/__fixtures__/quotaStops.js'
import { failedKindOf } from '../../cable/ringCounts.js'
import * as takeoverScreens from '../../lib/__fixtures__/takeoverScreens.js'
import { screen as claudeScreen } from '../claude/screen.js'
import { screen as codexScreen } from '../codex/screen.js'
import type { EngineScreen, ScreenReading } from '../facets/screen.js'
import { isApprovalDialog } from '../kit/questionPane.js'
import type { CaptureRead, Engine, Kind, ReadCapture } from './ledger.js'

const SRC = new URL('../../', import.meta.url)
// Plain path segments only: a ledger entry must not reach a file outside cli/src (`..`, an absolute path, a URL).
const PLAIN_PATH = /^[\w.-]+(?:\/[\w.-]+)*$/
const SCREENS: Readonly<Record<Engine, EngineScreen>> = { claude: claudeScreen, codex: codexScreen }
// The fixture modules a capture may name, fixed here so a ledger entry loads no module of its choosing.
const MODULES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  'cable/__fixtures__/quotaStops.ts': quotaStops,
  'lib/__fixtures__/takeoverScreens.ts': takeoverScreens,
}

export const readCapture: ReadCapture = (engine, capture, kind) => {
  if (!('export' in capture)) {
    const text = srcFile(capture.file)
    return text === null ? 'missing' : readPane(engine, text, kind)
  }
  const module = Object.hasOwn(MODULES, capture.file) ? MODULES[capture.file] : undefined
  if (module === undefined || !Object.hasOwn(module, capture.export)) return 'missing'
  const value = module[capture.export]
  if (typeof value === 'string') return capture.key === undefined ? readPane(engine, value, kind) : 'missing'
  if (value !== quotaStops.QUOTA_CASES || capture.key === undefined) return 'missing'
  const rows = quotaStops.QUOTA_CASES.filter(row => row.row === capture.key && row.engine === engine)
  if (rows.length === 0) return 'missing'
  // Decision 10: a quota stop or Codex's capacity sentence, each of which rings as Needs you.
  return kind === 'quota' && rows.every(row => failedKindOf(row.text, row.now) !== 'other') ? 'reads' : 'misread'
}

function srcFile(file: string): string | null {
  if (!PLAIN_PATH.test(file) || file.split('/').includes('..')) return null
  try {
    return readFileSync(new URL(file, SRC), 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return null
    throw error
  }
}

// A pane is never `quota`: a usage-limit menu on screen is a question, and the stop's words are read from the turn.
function readPane(engine: Engine, text: string, kind: Kind): CaptureRead {
  return kind !== 'quota' && readsAs(SCREENS[engine].inspect(text), kind) ? 'reads' : 'misread'
}

// Only the one thing the question watcher rings for (QuestionWatcher.tick, lib/questionController.ts), in its order: a
// question first; nothing under a dialog cut at the top, announced only joined to its hook's question, which no capture
// holds; then a dialog the person answers; then a queued question, only while its line or its opened view shows.
// Answers sent or a queued message wait on no one.
function readsAs(reading: ScreenReading, kind: Exclude<Kind, 'quota'>): boolean {
  const asked = reading.question?.kind === 'question' ? reading.question : null
  if (asked && !asked.partial && asked.question && asked.rows.length > 0) return kind === (isApprovalDialog(asked) ? 'permission' : 'question')
  if (asked?.partial) return false
  if (reading.dialog) return reading.dialog === kind
  return kind === 'queued' && !!(reading.queued?.line || reading.queued?.view)
}
