import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Snapshot, Source } from './ledger.js'
import { readSnapshots, snapshotFile, snapshotOf, snapshotText } from './snapshot.js'

const source = (id: string, text = id): Source => ({ id, where: 'codex-rs/tui/src/x.rs', text })

describe('snapshotOf', () => {
  it('sorts sources by id and keeps the first of an id', () => {
    // Code-unit order puts 'Z' before 'a'; localeCompare would not.
    const snap = snapshotOf('codex', '0.174.0', 'ref', [
      source('select:b.rs', 'first b'),
      source('a.rs'),
      source('select:b.rs', 'second b'),
      source('Z.rs'),
    ])
    expect(snap.sources.map((s) => s.id)).toEqual(['Z.rs', 'a.rs', 'select:b.rs'])
    expect(snap.sources[2].text).toBe('first b')
    expect(snap).toMatchObject({ engine: 'codex', version: '0.174.0', vendorRef: 'ref' })
  })
})

describe('snapshotText', () => {
  it('writes the fields in a fixed order, two-space JSON, one newline at the end', () => {
    const snap = {
      sources: [{ text: 'Added a dialog', where: 'CHANGELOG.md ## 2.1.351', version: '2.1.351', id: 'c1' }],
      vendorRef: 'anthropics/claude-code@v2.1.351 abc',
      version: '2.1.351',
      engine: 'claude',
    } as Snapshot
    expect(snapshotText(snap)).toBe(
      [
        '{',
        '  "engine": "claude",',
        '  "version": "2.1.351",',
        '  "vendorRef": "anthropics/claude-code@v2.1.351 abc",',
        '  "sources": [',
        '    {',
        '      "id": "c1",',
        '      "version": "2.1.351",',
        '      "where": "CHANGELOG.md ## 2.1.351",',
        '      "text": "Added a dialog"',
        '    }',
        '  ]',
        '}',
        '',
      ].join('\n'),
    )
  })
})

describe('snapshotFile', () => {
  it("names the file of an engine's version", () => {
    expect(snapshotFile('codex', '0.174.0').replaceAll('\\', '/')).toMatch(
      /\/cli\/src\/engines\/codex\/__fixtures__\/screen-sources-0\.174\.0\.json$/,
    )
  })
})

describe('readSnapshots', () => {
  let folder = ''
  afterEach(() => {
    if (folder) rmSync(folder, { recursive: true, force: true })
    folder = ''
  })
  const write = (name: string, body: string) => writeFileSync(join(folder, name), body)

  it('reads every snapshot of an engine and nothing else', () => {
    folder = mkdtempSync(join(tmpdir(), 'snapshot-spec-'))
    const a = snapshotOf('codex', '0.174.0', 'ref a', [source('view:A')])
    const b = snapshotOf('codex', '0.178.0', 'ref b', [source('loop:b.rs')])
    write('screen-sources-0.174.0.json', snapshotText(a))
    write('screen-sources-0.178.0.json', snapshotText(b))
    write('question-x.txt', 'not a snapshot')
    write('screen-sources-notes.md', 'not a snapshot')
    const read = readSnapshots('codex', folder).sort((x, y) => (x.version < y.version ? -1 : 1))
    expect(read).toEqual([a, b])
  })

  it("names the file that holds another engine's or another version's snapshot", () => {
    folder = mkdtempSync(join(tmpdir(), 'snapshot-spec-'))
    write('screen-sources-0.174.0.json', snapshotText(snapshotOf('claude', '0.174.0', 'ref', [])))
    expect(() => readSnapshots('codex', folder)).toThrow(/screen-sources-0.174.0.json/)
    write('screen-sources-0.174.0.json', snapshotText(snapshotOf('codex', '0.178.0', 'ref', [])))
    expect(() => readSnapshots('codex', folder)).toThrow(/screen-sources-0.174.0.json/)
  })

  it('names the file whose JSON does not parse', () => {
    folder = mkdtempSync(join(tmpdir(), 'snapshot-spec-'))
    write('screen-sources-0.174.0.json', '{ not json')
    expect(() => readSnapshots('codex', folder)).toThrow(/screen-sources-0.174.0.json/)
  })
})
