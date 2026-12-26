/** The door with the real Codex 0.180: `--version` alone, in a home of its own. Run by hand (vitest.real.config.ts). */
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkPin, codexShas, codexTools, codexVersion, linkPinned, Refused } from './lib/codex.js'
import { realCodex } from './testing/realCodex.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  return { PATH, folders: [] as string[] }
})
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const mkdtempSync = (prefix: string) => {
    const folder = fs.mkdtempSync(prefix)
    made.folders.push(folder)
    return folder
  }
  return { ...fs, mkdtempSync, default: { ...fs, mkdtempSync } }
})

process.env.PATH = made.PATH
const real = await realCodex()

let dir: string
let stays = false

beforeEach(() => {
  stays = false
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'codex-real-')))
  vi.stubEnv('TMPDIR', dir)
  made.folders.length = 0
})

afterEach(() => {
  vi.unstubAllEnvs()
  // Who was in that home may be there still.
  if (stays) console.error(`left · ${dir}`)
  else rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(!real.ok)(`the door, real Codex${real.why && ` (${real.why})`}`, () => {
  it('answers --version through the door, with a HOME and CODEX_HOME of its own', async () => {
    // Until it has ended: what it started may still run past the bound of a test.
    stays = true
    const version = await codexVersion().catch((error: unknown) => {
      stays = error instanceof Refused && error.exit === 6
      throw error
    })
    stays = false
    expect(version).toBe('0.180.0')
    expect(made.folders.map((folder) => dirname(folder))).toEqual([dir])
    expect(readdirSync(dir)).toEqual([])
  })

  it('pins codex-code-mode-host beside it, and the rg of its package', () => {
    checkPin()
    const shas = codexShas()
    expect(Object.keys(shas)).toEqual(['codex-code-mode-host', 'codex-path/rg', 'codex'])
    for (const sha of Object.values(shas)) expect(sha).toMatch(/^[0-9a-f]{64}$/)
    linkPinned(dir)
    const codex = realpathSync(join(dir, 'codex'))
    expect(codexTools()).toBe(dirname(dirname(codex)))
    expect(readdirSync(dirname(codex)).sort()).toEqual(['codex', 'codex-code-mode-host'])
    expect(readdirSync(codexTools())).toEqual(expect.arrayContaining(['bin', 'codex-package.json', 'codex-path', 'codex-resources']))
  })
})
