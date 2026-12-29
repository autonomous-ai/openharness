/** Every one-shot but Claude Code's and Codex's, which no signal ends (oneshot.real.spec.ts). */
import { describe, it, vi } from 'vitest'
import { tiedScene } from '../testing/tiedStandIn.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

const MODULE = JSON.stringify(new URL('./oneshot.ts', import.meta.url).href)
const q = JSON.stringify

describe.skipIf(process.platform === 'win32')('a one-shot worker', () => {
  it.each([
    ['cursor', 'CURSOR_PATH'],
    ['opencode', 'OPENCODE_PATH'],
    ['kilo', 'KILO_PATH'],
    ['pi', 'PI_PATH'],
    ['commandcode', 'COMMANDCODE_PATH'],
    ['grok', 'GROK_PATH'],
  ])('%s ends when the process that started it is killed', async (engine, variable) => {
    const scene = tiedScene()
    const fake = scene.program('engine', { withChild: true })
    const options = `{ prompt: 'p', cwd: ${q(scene.dir)}, timeoutMs: 120_000 }`
    const call = engine === 'grok' ? `void runGrokOneShot(${options}).catch(() => {})` : `void runRouterOneShot(${q(engine)}, ${options}).catch(() => {})`
    await scene.endsWithItsProcess(`import { runGrokOneShot, runRouterOneShot } from ${MODULE}\n${call}`, { env: { [variable]: fake, PATH: scene.dir }, count: 2 })
  }, 90_000)
})
