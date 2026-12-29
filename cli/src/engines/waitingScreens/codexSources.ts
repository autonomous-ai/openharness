// Codex's waiting-screen sources (#5625): what in `codex-rs/tui/src` can draw a screen that waits on the person.
// The patterns are heuristics fixed on rust-v0.174.0 and rust-v0.178.0 (plan decision 4); a wait they miss is found by
// hand, and a new shape a later version shows is the moment to widen them here, with a case in the spec.
import type { Source } from './ledger.js'

// Codex keeps its tests beside the code: `tests/…`, `tests.rs`, `*_tests.rs`, `test_support.rs`, `test_backend.rs`.
const TEST_FILE = /(?:^|\/)tests\/|(?:^|[/_])tests?(?:_\w+)?\.rs$/

// A column-0 `#[cfg(test)]` gates the item under it: a one-line `mod tests;`, a `mod tests { … }` or a test-only fn.
const TEST_GATE = '#[cfg(test)]'

const VIEW = /^impl(?:<[^>]*>)?\s+BottomPaneView(?:<[^>]*>)?\s+for\s+(\w+)/gm
// A screen that reads the terminal itself runs its own loop. `tui.rs` defines these streams and calls them on `self`,
// which is no loop of its own.
const LOOP_CALL = /(?<!self)\.(?:[a-z]+_)?(?:event|input)_stream\(\)/
const ONBOARDING_STEP = /^impl(?:<[^>]*>)?\s+StepStateProvider\s+for\s/m
const SELECT = /\bSelectionViewParams\s*\{/

export function isTestFile(path: string): boolean {
  return TEST_FILE.test(path)
}

/**
 * The text with every test-only item taken out: from a column-0 `#[cfg(test)]`, through the first column-0 line that
 * ends with `;` or `}`. The attributes under the gate end in `]`, so they stay inside the item.
 */
export function withoutTests(text: string): string {
  const kept: string[] = []
  let inTest = false
  for (const line of text.split('\n')) {
    if (!inTest && line.startsWith(TEST_GATE)) inTest = true
    if (!inTest) {
      kept.push(line)
      continue
    }
    const end = line.trimEnd()
    if (/^\S/.test(end) && (end.endsWith(';') || end.endsWith('}'))) inTest = false
  }
  return kept.join('\n')
}

function lineAt(text: string, index: number): string {
  const start = text.lastIndexOf('\n', index - 1) + 1
  const end = text.indexOf('\n', index)
  return text.slice(start, end === -1 ? undefined : end).trim()
}

function firstIndex(text: string, patterns: readonly RegExp[]): number | undefined {
  const found = patterns.map((pattern) => pattern.exec(text)?.index).filter((index) => index !== undefined)
  return found.length === 0 ? undefined : Math.min(...found)
}

/**
 * Every non-test file's `view:`, `loop:` and `select:` sources, in input order. Repeats (one view type in two files)
 * are kept: the snapshot drops them.
 */
export function codexSources(files: ReadonlyArray<{ path: string; text: string }>): Source[] {
  const sources: Source[] = []
  for (const file of files) {
    if (isTestFile(file.path)) continue
    const text = withoutTests(file.text)
    const where = `codex-rs/tui/src/${file.path}`
    for (const match of text.matchAll(VIEW)) {
      sources.push({ id: `view:${match[1]}`, where, text: lineAt(text, match.index) })
    }
    const loop = firstIndex(text, [LOOP_CALL, ONBOARDING_STEP])
    if (loop !== undefined) sources.push({ id: `loop:${file.path}`, where, text: lineAt(text, loop) })
    const select = firstIndex(text, [SELECT])
    if (select !== undefined) sources.push({ id: `select:${file.path}`, where, text: lineAt(text, select) })
  }
  return sources
}
