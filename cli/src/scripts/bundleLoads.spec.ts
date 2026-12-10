/**
 * scripts/lib/bundleLoads.mjs: build-bundle.mjs checks with it that every file the release ships loads only its own
 * files and Node's built-ins. These run the check on small builds in a folder of their own, and on the two hook scripts.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type BuildOptions, type BuildResult } from 'esbuild'
import { afterEach, describe, expect, it } from 'vitest'
import { bundleCheckOptions, byNameLoads, checkBuild, shippedAsWritten } from '../../scripts/lib/bundleLoads.mjs'

const CLI_ROOT = fileURLToPath(new URL('../..', import.meta.url))
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** A fresh folder, by its real path: esbuild resolves its working folder's links (macOS's /var), and paths through the
 *  link would then read as outside it. */
function folder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'harness-bundle-loads-')))
  dirs.push(dir)
  return dir
}

/** Builds entry.mjs, among [files] in a folder of its own, as the CLI's builds do, with the options the check needs.
 *  The output is under the build's working folder, as the release's dist/ is, so the metafile names a chunk
 *  `out/chunk-….mjs`, with no `./`. */
async function bundle(files: Record<string, string>, options: BuildOptions = {}): Promise<{ result: BuildResult, dir: string }> {
  const dir = folder()
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  const result = await build({
    absWorkingDir: dir,
    entryPoints: [join(dir, 'entry.mjs')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outdir: join(dir, 'out'),
    outExtension: { '.js': '.mjs' },
    nodePaths: [join(CLI_ROOT, 'node_modules')],
    logLevel: 'silent',
    ...bundleCheckOptions,
    ...options,
  })
  return { result, dir }
}

/** checkBuild's message for [results]; '' when they pass. */
function failure(...results: BuildResult[]): string {
  try {
    checkBuild(...results)
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

describe('checkBuild', () => {
  it('names each output and module a build leaves to load by name', async () => {
    // bufferutil is named external, so one installed up the tree is never bundled instead. node:fs is used, so the
    // build keeps its import and the check must pass it.
    const { result } = await bundle({
      'entry.mjs': "import { readFileSync } from 'node:fs'\ntry { require('bufferutil') } catch {}\nconsole.log(typeof readFileSync)\n",
    }, { external: ['bufferutil'] })
    expect(byNameLoads(result.metafile!)).toEqual([{ output: expect.stringMatching(/out\/entry\.mjs$/), module: 'bufferutil' }])
    expect(() => checkBuild(result)).toThrow(/out\/entry\.mjs: bufferutil/)
  })

  it('passes Node built-ins by either name, a relative file and a chunk of the same build', async () => {
    const { result } = await bundle({
      'entry.mjs': [
        "import { readFileSync } from 'node:fs'",
        "import { join } from 'path'",
        "import './beside.mjs'",
        "const { statSync } = require('fs')",
        "const later = await import('./later.mjs')",
        'console.log(typeof readFileSync, typeof join, typeof statSync, later.at)',
        '',
      ].join('\n'),
      'later.mjs': 'export const at = 1\n',
    }, { external: ['./beside.mjs'], splitting: true })
    // Each of these reaches the metafile as an external import, and the chunks as imports of out/, so the check is
    // what passes them.
    const imports = Object.values(result.metafile!.outputs).flatMap((output) => output.imports)
    expect(imports.filter((entry) => entry.external).map((entry) => entry.path).sort()).toEqual(['./beside.mjs', 'fs', 'node:fs', 'path'])
    expect(imports.filter((entry) => !entry.external).map((entry) => entry.path)).toContainEqual(expect.stringMatching(/^out\/chunk-\w+\.mjs$/))
    expect(byNameLoads(result.metafile!)).toEqual([])
    expect(() => checkBuild(result)).not.toThrow()
  })

  it('fails require() and import() with a name the bundler cannot read, at log level silent', async () => {
    const { result } = await bundle({
      'entry.mjs': 'const name = process.argv[2]\ntry { require(name) } catch {}\nawait import(name)\n',
    })
    expect(() => checkBuild(result)).toThrow(/entry\.mjs:2: /)
    expect(() => checkBuild(result)).toThrow(/entry\.mjs:3: /)
  })

  it('fails an import by an absolute path: none is allowed yet', async () => {
    const { result } = await bundle({ 'entry.mjs': "import '/opt/harness/addon.mjs'\n" }, { external: ['/opt/harness/addon.mjs'] })
    expect(() => checkBuild(result)).toThrow(/: \/opt\/harness\/addon\.mjs/)
  })

  it('lists every failing build in one error', async () => {
    const left = await bundle({ 'entry.mjs': "import 'left-pad'\n" }, { external: ['left-pad'] })
    const right = await bundle({ 'entry.mjs': "import 'right-pad'\n" }, { external: ['right-pad'] })
    // The left build twice: an identical line appears once.
    expect(failure(left.result, right.result, left.result).split('\n')).toEqual([
      'the bundle loads modules by name (cli/scripts/lib/bundleLoads.mjs):',
      expect.stringMatching(/^ {2}\S*out\/entry\.mjs: left-pad$/),
      expect.stringMatching(/^ {2}\S*out\/entry\.mjs: right-pad$/),
    ])
  })

  it('refuses a build without a metafile', () => {
    expect(() => checkBuild({ warnings: [] } as never)).toThrow('metafile: true')
  })
})

describe('shippedAsWritten', () => {
  it('fails a script that imports a package by name, naming the script', async () => {
    const hook = join(folder(), 'hook.mjs')
    writeFileSync(hook, "import pad from 'left-pad'\nimport { readFileSync } from 'node:fs'\nconsole.log(pad, readFileSync)\n")
    const message = failure(await shippedAsWritten(hook))
    expect(message).toMatch(/hook\.mjs: left-pad/)
    expect(message).not.toMatch(/node:fs/)
  })

  it('passes the two hook scripts as they ship', async () => {
    const results = await Promise.all(['hook/notify.mjs', 'hook/statusline.mjs'].map((file) => shippedAsWritten(join(CLI_ROOT, file))))
    expect(() => checkBuild(...results)).not.toThrow()
  })
})
