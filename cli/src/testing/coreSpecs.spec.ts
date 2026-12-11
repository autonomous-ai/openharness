import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CORE_FILES, CORE_SPECS, readPathList } from './coreGate.js'
import { assertCoreSpecsCurrent, coreSpecs, renderCoreSpecs } from './coreSpecs.js'

const SRC = join(__dirname, '..')

describe('the specs that guard a listed file', () => {
  let src: string
  const write = (path: string, text = ''): void => {
    mkdirSync(dirname(join(src, path)), { recursive: true })
    writeFileSync(join(src, path), text)
  }
  beforeAll(() => {
    src = mkdtempSync(join(tmpdir(), 'core-specs-'))
    write('lib/a.ts', 'export const x = 1\nexport type T = number\n')
    write('lib/ab.ts', 'export const z = 1\n')
    write('lib/dir/index.ts', 'export const y = 1\n')
    // Beside a listed file: its own spec or test, and one with one more part in its name.
    write('lib/a.spec.ts')
    write('lib/a.test.ts')
    write('lib/a.windows.spec.ts')
    // Not beside one: another file's spec, and two more parts.
    write('lib/ab.spec.ts')
    write('lib/a.x.y.spec.ts')
    // Importing one directly, for its code.
    write('other/static.spec.ts', "import { x } from '../lib/a.js'\n")
    write('other/reexport.spec.ts', "export { x } from '../lib/a.js'\n")
    write('other/dynamic.spec.ts', "const loaded = await import('../lib/a.js')\n")
    write('other/mock.spec.ts', "import { vi } from 'vitest'\nvi.mock('../lib/a.js', () => ({ x: 2 }))\n")
    write('other/doMock.spec.ts', "import { vi } from 'vitest'\nvi.doMock('../lib/a.js')\n")
    write('other/actual.spec.ts', "import { vi } from 'vitest'\nconst real = await vi.importActual('../lib/a.js')\n")
    write('other/folder.spec.ts', "import { y } from '../lib/dir'\n")
    // Types only, a package, and folders the walk skips.
    write('other/typeOnly.spec.ts', "import type { T } from '../lib/a.js'\n")
    write('other/typeNamed.spec.ts', "import { type T } from '../lib/a.js'\n")
    write('other/typeExport.spec.ts', "export type { T } from '../lib/a.js'\n")
    write('other/package.spec.ts', "import { x } from 'lib/a.js'\n")
    write('node_modules/pkg/a.spec.ts', "import { x } from '../../lib/a.js'\n")
    write('.hidden/a.spec.ts', "import { x } from '../lib/a.js'\n")
  })
  afterAll(() => rmSync(src, { recursive: true, force: true }))

  it('are the specs beside it and the specs that import it for its code, sorted, with /', () => {
    expect(coreSpecs(src, ['lib/a.ts', 'lib/dir/index.ts'])).toEqual([
      'lib/a.spec.ts',
      'lib/a.test.ts',
      'lib/a.windows.spec.ts',
      'other/actual.spec.ts',
      'other/doMock.spec.ts',
      'other/dynamic.spec.ts',
      'other/folder.spec.ts',
      'other/mock.spec.ts',
      'other/reexport.spec.ts',
      'other/static.spec.ts',
    ])
  })

  it('render as a path list that reads back as they are', () => {
    const file = join(src, 'specs.txt')
    const text = renderCoreSpecs(['lib/a.spec.ts', 'other/static.spec.ts'])
    expect(text.startsWith('#')).toBe(true)
    expect(text.endsWith('lib/a.spec.ts\nother/static.spec.ts\n')).toBe(true)
    writeFileSync(file, text)
    expect(readPathList(file)).toEqual(['lib/a.spec.ts', 'other/static.spec.ts'])
  })

  describe('the committed list', () => {
    const listed = ['lib/a.spec.ts', 'lib/a.test.ts', 'lib/a.windows.spec.ts', 'other/actual.spec.ts', 'other/doMock.spec.ts',
      'other/dynamic.spec.ts', 'other/folder.spec.ts', 'other/mock.spec.ts', 'other/reexport.spec.ts', 'other/static.spec.ts']
    beforeAll(() => write(CORE_FILES, '# The listed files.\nlib/a.ts\nlib/dir/index.ts\n'))

    it('is current as the generator renders it, also with a Windows checkout\'s CRLF line ends', () => {
      write(CORE_SPECS, renderCoreSpecs(listed))
      expect(() => assertCoreSpecsCurrent(src)).not.toThrow()
      write(CORE_SPECS, renderCoreSpecs(listed).replace(/\n/g, '\r\n'))
      expect(() => assertCoreSpecsCurrent(src)).not.toThrow()
    })

    it('missing a guarding spec is stale: the check names the fix and leaves the file as it was', () => {
      write(CORE_SPECS, renderCoreSpecs(listed.filter((spec) => spec !== 'other/static.spec.ts')))
      const before = readFileSync(join(src, CORE_SPECS))
      expect(() => assertCoreSpecsCurrent(src)).toThrow(
        `src/${CORE_SPECS} is out of date: run \`npx tsx scripts/gen-core-specs.ts\` in cli/ and commit it.`)
      expect(readFileSync(join(src, CORE_SPECS)).equals(before)).toBe(true)
    })
  })
})

it(`src/${CORE_SPECS} is current: every spec that guards a file of src/${CORE_FILES}`, () => {
  expect(() => assertCoreSpecsCurrent(SRC)).not.toThrow()
  // It parses every spec of the CLI, some 1,650: 2-3 s alone at a load of 20 (2026-12-09), seconds more on a busy
  // machine, as the architecture spec's walk of the core (its WALK_TIMEOUT_MS).
}, 60_000)
