import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bundleRuntime } from '../../scripts/lib/bundleLoads.mjs'

const { leanBlock } = await import('../../scripts/lib/leanBlock.mjs' as string) as {
  leanBlock: (files: Record<string, string>, options: { quality: number }) => string
}

// check-lean-bundle.mjs runs before a release is uploaded (bundle-cli.sh; publish-cli-staging.sh, with or
// without --no-build). These run it on a fake cli.js whose lean bundle passes its load checks: src/leanEntry.spec.ts runs it on a
// real build.
const script = join(process.cwd(), 'scripts', 'check-lean-bundle.mjs')
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const COPYRIGHT = '/*! harness v0.0.1 - Copyright (c) 2026 Autonomous, Inc. - MIT (https://github.com/autonomous-ai/openharness) */\n'
/** The require an older checkout's build put first: it loads any name. */
const OLD_REQUIRE = 'import{createRequire as ___cr}from"module";const require=___cr(import.meta.url);'
/** [code] as build-bundle.mjs writes a file: its copyright line, then [require]. */
const built = (code: string, require = bundleRuntime.banner.js): string => `${COPYRIGHT}${require}\n${code}`

/** A lean bundle whose master answers its probe, whose core's entry refuses to run, and whose three modules load. */
const LEAN: Record<string, string> = {
  'harnessd.mjs': built("if (process.argv[2] === '__harnessd-probe') console.log('harnessd-probe ok')\n"),
  'harnessd-core.mjs': built("process.stderr.write('runs a core only for the cli.js a master names\\n'); process.exit(2)\n"),
  'masterProcess-AB12.mjs': built('export {}\n'),
  'serviceProcess-AB12.mjs': built('export {}\n'),
  'core-coreProcess-AB12.mjs': built('export {}\n'),
}

/** A cli.js that starts with [require] and carries [lean], in a folder of its own. */
function cli(require: string, lean: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-lean-check-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'cli.js'), `#!/usr/bin/env node\n${built('console.log("cli")\n', require)}${leanBlock(lean, { quality: 1 })}`)
  return join(dir, 'cli.js')
}

const check = (file: string) => spawnSync(process.execPath, [script, file], { encoding: 'utf8', timeout: 60_000 })

describe('check-lean-bundle.mjs', () => {
  it("passes a cli.js and lean files that each start with this checkout's guarded require", () => {
    const run = check(cli(bundleRuntime.banner.js, LEAN))
    expect(run.status, run.stderr).toBe(0)
    expect(run.stdout).toContain('the master answers its probe, and 3 modules load')
  })

  it('refuses a cli.js an older checkout built, whose require loads any name, naming it', () => {
    const file = cli(OLD_REQUIRE, LEAN)
    const run = check(file)
    expect(run.status).toBe(1)
    expect(run.stderr).toContain(`error: ${file}: does not start with this checkout's guarded require`)
  })

  it('refuses a lean file without the guarded require, naming it', () => {
    const run = check(cli(bundleRuntime.banner.js, { ...LEAN, 'serviceProcess-AB12.mjs': built('export {}\n', OLD_REQUIRE) }))
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("its lean file serviceProcess-AB12.mjs does not start with this checkout's guarded require")
  })

  it('is run on the cli.js a release bundles, and by staging before anything is uploaded, with or without --no-build', () => {
    const read = (name: string) => readFileSync(join(process.cwd(), 'scripts', name), 'utf8')
    const bundle = read('bundle-cli.sh')
    expect(bundle.indexOf('node scripts/check-lean-bundle.mjs dist/cli.js')).toBeGreaterThan(bundle.indexOf('npm run bundle'))
    const staging = read('publish-cli-staging.sh')
    const at = staging.indexOf('node "$ROOT/scripts/check-lean-bundle.mjs" "$CLI"')
    // After the build step's `fi`: the existence check of the files it uploads follows it.
    expect(at).toBeGreaterThan(staging.indexOf('[ -f "$CLI" ]'))
    expect(at).toBeLessThan(staging.indexOf('python3 -I "$ROOT/../scripts/gcs_put_once.py"'))
  })
})
