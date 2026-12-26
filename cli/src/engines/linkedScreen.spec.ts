/** An address over an agent's working line and one under it, each drawn as a link: its rows between them are read, on real
 *  screens of both engines (#6253). */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { screenFor } from './screens.js'

const capture = (engine: string, name: string) => readFileSync(new URL(`./${engine}/__fixtures__/links-working-${name}.txt`, import.meta.url), 'utf8')

it.each([
  ['claude', '2.1.358-80x24', 'Processing...', false, true],
  ['codex', '0.180.0-80x24', 'Working', true, false],
  ['codex', 'words-in-box-0.180.0-80x24', 'Working', true, true],
] as const)('%s at work between two links: %s', (engine, name, label, waiting, draft) => {
  const pane = capture(engine, name), rows = pane.split('\n').flatMap((row, i) => row.includes('\u001b]8;') ? [i] : [])
  expect(rows.length).toBeGreaterThan(1)
  for (const shown of [pane, pane.replaceAll('\u001b\\', '\u0007')]) {
    const read = screenFor(engine).inspect(shown)
    expect(read).toMatchObject({ busy: true, activity: { label } })
    expect([read.waiting ?? false, read.pane.draft]).toEqual([waiting, draft])
  }
})
