/**
 * scripts/lib/bundleLoads.mjs: build-bundle.mjs checks with it that every file the release ships loads only its own
 * files and Node's built-ins. These run the check on small builds in a folder of their own, and on the two hook scripts,
 * and run small builds that take bundleRuntime, as every build of the CLI does.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type BuildOptions, type BuildResult } from 'esbuild'
import { afterEach, describe, expect, it } from 'vitest'
import { bundleCheckOptions, bundleRuntime, byNameLoads, checkBuild, shippedAsWritten } from '../../scripts/lib/bundleLoads.mjs'
import { sourceFiles } from '../testing/sourceFiles.js'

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

  it("fails an import of Node's module built-in by either name and of every kind: it loads any module by name", async () => {
    // Each line loads left-pad through it, and the metafile names only the built-in.
    const { result } = await bundle({
      'entry.mjs': [
        "import { createRequire } from 'node:module'",
        "try { createRequire(import.meta.url)('left-pad') } catch {}",
        "try { require('module')._load('left-pad') } catch {}",
        "try { (await import('node:module')).createRequire(import.meta.url)('left-pad') } catch {}",
        '',
      ].join('\n'),
    })
    const imports = Object.values(result.metafile!.outputs).flatMap((output) => output.imports)
    expect(imports.map(({ kind, path }) => `${kind} ${path}`).sort()).toEqual(['dynamic-import node:module', 'import-statement node:module', 'require-call module'])
    expect(byNameLoads(result.metafile!).map(({ module }) => module).sort()).toEqual(['module', 'node:module', 'node:module'])
    expect(failure(result).split('\n').slice(1).sort()).toEqual(['  out/entry.mjs: module', '  out/entry.mjs: node:module'])
  })

  it('fails require() and import() with a name the bundler cannot read, at log level silent', async () => {
    const { result } = await bundle({
      'entry.mjs': 'const name = process.argv[2]\ntry { require(name) } catch {}\nawait import(name)\n',
    })
    expect(() => checkBuild(result)).toThrow(/entry\.mjs:2: /)
    expect(() => checkBuild(result)).toThrow(/entry\.mjs:3: /)
  })

  it.each(['../up.mjs', './../up.mjs', './..\\up.mjs'])("fails an external relative path out of the output's folder: %s", async (path) => {
    // Made external as written, by a plugin, as the release makes its shared built-in assets file. Node reads a
    // backslash in an import's path as a slash.
    const { result } = await bundle({ 'entry.mjs': `import ${JSON.stringify(path)}\n` }, {
      plugins: [{ name: 'up', setup: (build) => build.onResolve({ filter: /up\.mjs$/ }, () => ({ path, external: true })) }],
    })
    expect(byNameLoads(result.metafile!)).toEqual([{ output: expect.stringMatching(/out\/entry\.mjs$/), module: path }])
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

  it('names a file outside the working folder by its absolute path', async () => {
    // As the release build with a BUNDLE_OUT_DIR elsewhere: esbuild names each file from the build's working folder,
    // which here is a run of ../ to the temp folder.
    const { result, dir } = await bundle({ 'entry.mjs': "import 'left-pad'\nawait import(process.argv[2])\n" },
      { external: ['left-pad'], absWorkingDir: process.cwd() })
    const [, load, unread] = failure(result).split('\n')
    expect(load).toBe(`  ${join(dir, 'out', 'entry.mjs')}: left-pad`)
    expect(unread.startsWith(`  ${join(dir, 'entry.mjs')}:2: `)).toBe(true)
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

  it('fails a script that imports a file of its own: the file is not shipped beside it', async () => {
    const dir = folder()
    writeFileSync(join(dir, 'beside.mjs'), 'export const at = 1\n')
    writeFileSync(join(dir, 'hook.mjs'), "import { at } from './beside.mjs'\nconsole.log(at)\n")
    await expect(shippedAsWritten(join(dir, 'hook.mjs'))).rejects.toThrow(/hook\.mjs is shipped alone, so it imports no file: .*beside\.mjs/)
  })

  it('passes the two hook scripts as they ship', async () => {
    const results = await Promise.all(['hook/notify.mjs', 'hook/statusline.mjs'].map((file) => shippedAsWritten(join(CLI_ROOT, file))))
    expect(() => checkBuild(...results)).not.toThrow()
  })
})

describe('bundleRuntime', () => {
  it('throws on every require of either helper', async () => {
    // ws requires each helper inside a try and takes its JavaScript path when the require throws. A second require must
    // throw too: one that returned the module's empty exports would leave ws calling a method that is not there.
    const { result, dir } = await bundle({
      'entry.mjs': [
        'const outcomes = []',
        "try { require('bufferutil'); outcomes.push('loaded') } catch (error) { outcomes.push(error.message) }",
        "try { require('bufferutil'); outcomes.push('loaded') } catch (error) { outcomes.push(error.message) }",
        "try { require('utf-8-validate'); outcomes.push('loaded') } catch (error) { outcomes.push(error.message) }",
        'console.log(JSON.stringify(outcomes))',
        '',
      ].join('\n'),
    }, { ...bundleRuntime, minify: true, keepNames: true })
    const out = join(dir, 'out', 'entry.mjs')
    expect(() => checkBuild(result)).not.toThrow()
    expect(readFileSync(out, 'utf8')).not.toMatch(/bufferutil|utf-8-validate/)
    expect(execFileSync(process.execPath, [out], { encoding: 'utf8' }).trim()).toBe('["not bundled","not bundled","not bundled"]')
  })

  it("gives a require that loads Node's built-ins and throws naming any other name", async () => {
    const { dir } = await bundle({
      'entry.mjs': 'const name = process.argv[2]\ntry { console.log(typeof require(name)) } catch (error) { console.log(error.message) }\n',
    }, bundleRuntime)
    const run = (name: string) => execFileSync(process.execPath, [join(dir, 'out', 'entry.mjs'), name], { encoding: 'utf8' }).trim()
    expect(run('node:fs')).toBe('object')
    expect(run('fs')).toBe('object')
    expect(run('left-pad')).toBe('harness loads no module by name: left-pad')
    // A built-in, but one that loads any module by name.
    expect(run('module')).toBe('harness loads no module by name: module')
    expect(run('node:module')).toBe('harness loads no module by name: node:module')
  })

  it('keeps ws working: 64 KiB of bytes and a UTF-8 text each way over a local socket', async () => {
    // Past ws's sizes for its helpers (48 bytes to mask, 32 to unmask), so each frame takes the path a helper would
    // otherwise have taken. ws checks each text it receives is UTF-8, the other helper's work.
    const { dir } = await bundle({
      'entry.mjs': [
        "import { randomBytes } from 'node:crypto'",
        "import { WebSocket, WebSocketServer } from 'ws'",
        "const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })",
        "server.on('connection', (socket) => socket.on('message', (data, binary) => socket.send(data, { binary })))",
        "await new Promise((resolve) => server.once('listening', resolve))",
        'const sent = randomBytes(65536)',
        "const text = 'é ✓ € '.repeat(64)",
        'const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`)',
        "client.on('error', (error) => { console.error(error); process.exit(1) })",
        "const echo = (data) => new Promise((resolve) => { client.once('message', (echoed, binary) => resolve({ echoed, binary })); client.send(data) })",
        "await new Promise((resolve) => client.once('open', resolve))",
        'const bytes = await echo(sent)',
        'const words = await echo(text)',
        'console.log(JSON.stringify({ same: bytes.binary && Buffer.compare(sent, bytes.echoed) === 0, text: !words.binary && words.echoed.toString() === text }))',
        'client.close()',
        'server.close()',
        '',
      ].join('\n'),
    }, { ...bundleRuntime, minify: true, keepNames: true })
    expect(execFileSync(process.execPath, [join(dir, 'out', 'entry.mjs')], { encoding: 'utf8', timeout: 15_000 }).trim()).toBe('{"same":true,"text":true}')
  })

  it("names ws's helpers in no build of the CLI but bundleLoads.mjs", () => {
    // Every build of the CLI takes bundleRuntime, so the way it treats the helpers is written once, here.
    const own = new Set(['scripts/lib/bundleLoads.mjs', 'scripts/lib/bundleLoads.d.mts', 'src/scripts/bundleLoads.spec.ts'])
    const files = ['build-bundle.mjs', 'build.mjs', ...['src', 'scripts', 'e2e']
      .flatMap((root) => sourceFiles(join(CLI_ROOT, root)).map((file) => `${root}/${file}`))]
      .filter((file) => /\.[cm]?[jt]s$/.test(file) && !own.has(file))
    expect(files.filter((file) => /\b(?:bufferutil|utf-8-validate)\b/.test(readFileSync(join(CLI_ROOT, file), 'utf8')))).toEqual([])
  })
})
