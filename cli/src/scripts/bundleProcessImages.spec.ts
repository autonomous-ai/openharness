/**
 * A CLI built from source on a Mac makes its native helper itself (build-bundle.mjs), and a release never does: it
 * names its own artifact or is refused. Each build here ends before anything is bundled. `darwin.mjs` has it take the
 * Mac's path on every system, and DEVELOPER_DIR names a missing folder, as on a Mac without the command line tools:
 * nothing of this computer's tools is asked for or installed. The whole helper in a finished bundle is leanEntry.spec.ts's.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const CLI_ROOT = fileURLToPath(new URL('../..', import.meta.url))
const LINE = 'error: A CLI built on a Mac needs Xcode\'s command line tools, for its native helper. Install them with: xcode-select --install'

describe.skipIf(process.platform === 'win32')('a bundle built on a Mac with no artifact named', () => {
  let scratch = ''
  let env: Record<string, string> = {}
  beforeEach(() => {
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'bundle-images-')))
    const darwin = join(scratch, 'darwin.mjs')
    writeFileSync(darwin, 'Object.defineProperty(process, "platform", { value: "darwin" })\n')
    for (const folder of ['home', 'tmp']) mkdirSync(join(scratch, folder))
    env = { HOME: join(scratch, 'home'), TMPDIR: join(scratch, 'tmp'), PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      NODE_OPTIONS: `--import=${pathToFileURL(darwin)}`, DEVELOPER_DIR: join(scratch, 'no-tools') }
  })
  afterEach(() => { rmSync(scratch, { recursive: true, force: true }) })

  /** Every file under [folder], and the sha256 of what it holds. */
  const holds = (folder: string) => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort()
    .map((file) => [file, createHash('sha256').update(readFileSync(file)).digest('hex')]))
  /** A bundle over an earlier one, in a folder of this test's own. */
  const bundle = (more: Record<string, string> = {}) => {
    const out = join(scratch, 'out')
    mkdirSync(out)
    writeFileSync(join(out, 'cli.js'), 'the bundle before\n')
    const before = holds(out)
    const run = spawnSync(process.execPath, ['build-bundle.mjs'], { cwd: CLI_ROOT, encoding: 'utf8', env: { ...env, BUNDLE_OUT_DIR: out, ...more } })
    expect(holds(out)).toEqual(before)
    return run
  }

  it('says in one line what to install where the tools are missing, and leaves the bundle before it', () => {
    const run = bundle()
    expect({ status: run.status, stderr: run.stderr }).toEqual({ status: 1, stderr: `${LINE}\n` })
    expect(readdirSync(join(scratch, 'tmp'))).toEqual([])
  })

  // The tools' own python3, by its path: /usr/bin's is Apple's stand-in, which asks macOS to install the tools whenever it
  // finds none, as with an SDKROOT that names an SDK no longer there. These tools' python3 is a script of this test's.
  describe.runIf(process.platform === 'darwin')('with tools whose builder', () => {
    const builder = (script: string, more?: Record<string, string>) => {
      mkdirSync(join(scratch, 'tools/usr/bin'), { recursive: true })
      writeFileSync(join(scratch, 'tools/usr/bin/python3'), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
      return bundle({ DEVELOPER_DIR: join(scratch, 'tools'), ...more })
    }

    it.each([
      ['fails, by its reason alone', 'printf "Traceback:\\nRuntimeError: clang failed: no space\\n" >&2; exit 1',
        'error: The CLI\'s native helper could not be built: clang failed: no space\n'],
      ['runs out of time, by its reason alone', 'printf "Traceback:\\nsubprocess.TimeoutExpired: clang timed out\\n" >&2; exit 1',
        'error: The CLI\'s native helper could not be built: clang timed out\n'],
      ['leaves half a helper', 'printf \'{"schema":1,"platform":"darwin","base64":"AAAA\' > "$3"', expect.stringMatching(/^error: .*JSON.*\n$/)],
      ['is stopped in the middle', 'printf \'{"schema":1\' > "$3"; kill -KILL $$', expect.stringMatching(/^error: The CLI's native helper could not be built: .*\n$/)],
    ])('%s: the build ends, and leaves nothing behind', (_, script, stderr) => {
      const run = builder(script)
      expect({ status: run.status, stderr: run.stderr }).toEqual({ status: 1, stderr })
      expect(readdirSync(join(scratch, 'tmp'))).toEqual([])
    })

    it('is given no SDK or toolchain the shell names', () => {
      const run = builder('echo "RuntimeError: given <$SDKROOT$TOOLCHAINS>" >&2; exit 1', { SDKROOT: join(scratch, 'no-sdk'), TOOLCHAINS: 'none' })
      expect(run.stderr).toBe('error: The CLI\'s native helper could not be built: given <>\n')
    })
  })

  it('is refused as a release, which never builds a helper of its own', () => {
    const run = bundle({ HARNESS_REQUIRE_PROCESS_IMAGES: '1' })
    expect(run.status).not.toBe(0)
    expect(run.stderr).toContain('Release requires HARNESS_PROCESS_IMAGES_ARTIFACT')
    expect(run.stderr).not.toContain(LINE)
  })

  it('has install-cli.sh change nothing on the computer', () => {
    // install-cli.sh in a checkout of its own, whose bundle step is this checkout's.
    const cli = join(scratch, 'checkout', 'cli')
    for (const folder of ['scripts/lib', 'node_modules']) mkdirSync(join(cli, folder), { recursive: true })
    for (const file of ['scripts/install-cli.sh', 'package.json']) copyFileSync(join(CLI_ROOT, file), join(cli, file))
    for (const name of ['build-bundle.mjs', 'src', 'hook', 'assets', 'tsconfig.json']) symlinkSync(join(CLI_ROOT, name), join(cli, name))
    writeFileSync(join(cli, 'scripts/lib/build-label.sh'), 'harness_build_label() { echo 0.0.0-dev.test; }\n')
    writeFileSync(join(cli, 'node_modules/.package-lock.json'), '{}\n')
    const [installed, bin] = [join(scratch, 'installed'), join(scratch, 'bin')]
    for (const folder of [installed, bin]) mkdirSync(folder)
    for (const file of [join(installed, 'cli.js'), join(installed, 'notify.mjs'), join(bin, 'harness')]) writeFileSync(file, 'the install before\n')
    const before = [installed, bin, env.HOME].map(holds)
    const run = spawnSync('bash', [join(cli, 'scripts/install-cli.sh')], { cwd: scratch, encoding: 'utf8',
      env: { ...env, ADAPTER_CLI_DIR: installed, HARNESS_BIN_DIR: bin, npm_config_cache: join(scratch, 'npm'), npm_config_update_notifier: 'false' } })
    expect([installed, bin, env.HOME].map(holds)).toEqual(before)
    expect(run.status).not.toBe(0)
    expect(run.stderr.split('\n')).toContain(LINE)
  })
})
