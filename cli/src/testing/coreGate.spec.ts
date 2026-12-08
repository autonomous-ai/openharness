import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readPathList } from './coreGate.js'

it('reads a path list: one path a line, without its comments, blank lines or a Windows checkout\'s \\r', () => {
  const dir = mkdtempSync(join(tmpdir(), 'core-gate-'))
  try {
    const file = join(dir, 'list.txt')
    writeFileSync(file, '# what the list is\r\n#\r\ncore/a.ts\r\n\r\nlib/b.ts\nservices/c.ts\n')
    expect(readPathList(file)).toEqual(['core/a.ts', 'lib/b.ts', 'services/c.ts'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
