import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createCodexUpdate, type UpdateEntry } from './codexUpdate.js'
import { codexUpdateHost } from './codexUpdateHost.js'

// The update behind Skip on the real host (codexUpdateHost.ts) in a throwaway npm prefix: what a kill or a failed
// install leaves (#6109, part 2; Builder08's read).
let root: string, prefix: string, modules: string, target: string, aside: string, staging: string, lines: string[]
const script = (path: string, body: string) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755) }
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'r6109-'))); prefix = join(root, 'prefix'); lines = []
  modules = join(prefix, 'lib', 'node_modules'); target = join(modules, '@openai', 'codex')
  aside = join(modules, '@openai', '.harness-codex-before-update'); staging = join(modules, '.harness-codex-update')
  mkdirSync(join(prefix, 'bin'), { recursive: true })
  script(join(target, 'bin', 'codex.js'), 'echo codex-cli 0.175.0')
  writeFileSync(join(target, 'rest'), 'x')
  script(join(modules, 'npm', 'bin', 'npm-cli.js'), '')
  symlinkSync('../lib/node_modules/@openai/codex/bin/codex.js', join(prefix, 'bin', 'codex'))
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })
const host = () => codexUpdateHost({ dataDir: root, home: join(root, 'home'), platform: 'darwin', log: (l) => { lines.push(l) }, env: async () => ({ PATH: `${join(prefix, 'bin')}:/usr/bin:/bin` }) })
const running = (): UpdateEntry => ({ key: join(target, 'bin', 'codex.js'), version: '0.175.0', path: join(prefix, 'bin', 'codex'), real: join(target, 'bin', 'codex.js'), state: 'running', at: Date.now(), pid: 2 ** 22 + 7, pidStart: 'gone' })

it('killed between the renames, its bin link leading nowhere: a start puts the Codex back by the record', async () => {
  const deps = host(); await deps.write([running()])
  renameSync(target, aside)
  await createCodexUpdate(deps).resumed(1)
  expect(existsSync(target)).toBe(true)
})
it('the same, while the dead swap\'s own hold still stands', async () => {
  const deps = host(); await deps.write([running()]); const release = await deps.hold()
  // The dead swap's holder ends by itself (HOLD_MS); here, a little after the start.
  setTimeout(() => { void release!() }, 300)
  // The program resolves here, so that this case shows the hold alone.
  const seen = { ...deps, program: async () => ({ path: running().path, real: running().real, key: running().key }) }
  renameSync(target, aside)
  await createCodexUpdate(seen).resumed(1)
  expect(existsSync(target)).toBe(true)
})
it('an installer that did not end well leaves half a package whose program answers: it is not swapped in', async () => {
  script(join(prefix, 'bin', 'node'), `mkdir -p '${staging}/lib/node_modules/@openai/codex/bin'\nprintf '#!/bin/sh\\necho codex-cli 0.180.0\\n' > '${staging}/lib/node_modules/@openai/codex/bin/codex.js'\nchmod 755 '${staging}/lib/node_modules/@openai/codex/bin/codex.js'\nexit 1`)
  await createCodexUpdate(host()).skipped()
  expect(existsSync(join(target, 'rest'))).toBe(true)
})

const npmDone = () => script(join(prefix, 'bin', 'node'), `mkdir -p '${staging}/lib/node_modules/@openai/codex/bin'\nprintf '#!/bin/sh\\nexit 3\\n' > '${staging}/lib/node_modules/@openai/codex/bin/codex.js'\nprintf '#!/bin/sh\\ncase "$0" in *harness-codex-update*) echo codex-cli 0.180.0;; *) exit 3;; esac\\n' > '${staging}/lib/node_modules/@openai/codex/bin/codex.js'\nchmod 755 '${staging}/lib/node_modules/@openai/codex/bin/codex.js'`)
it('a rename back that failed once: the next start puts the Codex back, by a failed entry too', async () => {
  npmDone(); const deps = host(); let refuse = true
  const flaky = { ...deps, move: async (from: string, to: string) => { if (refuse && from === aside) throw Object.assign(new Error('x'), { code: 'EIO' }); await deps.move(from, to) } }
  await createCodexUpdate(flaky).skipped(); refuse = false
  await createCodexUpdate(deps).resumed(1)
  expect(existsSync(target)).toBe(true)
})
it('a staging folder that can\'t be deleted doesn\'t keep the Codex away: it goes back first', async () => {
  const deps = host(); await deps.write([running()]); renameSync(target, aside); mkdirSync(staging)
  const stuck = { ...deps, remove: async (path: string) => { if (path === staging) throw Object.assign(new Error('x'), { code: 'ENOTEMPTY' }); await deps.remove(path) } }
  await createCodexUpdate(stuck).resumed(1)
  expect(existsSync(target)).toBe(true)
})
