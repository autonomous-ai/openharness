/**
 * Every file the release ships loads only its own files and Node's built-ins. A module loaded by name is looked up in
 * folders that are not part of the install (node_modules folders up the tree, NODE_PATH, Node's global folders), so
 * what runs would depend on what those folders hold. build-bundle.mjs checks each of its builds with checkBuild.
 */
import { isBuiltin } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const absentModule = fileURLToPath(new URL('./absentModule.cjs', import.meta.url))

/** Node's module built-in, by either name: a built-in, but its createRequire, _load and the rest load any module by
 *  name, and the bundler records only the built-in, not the name loaded through it. */
const loaderBuiltin = /^(?:node:)?module$/

/** What every build of the CLI takes so that it loads only its own files and Node's built-ins:
 *  - alias: ws's optional native helpers, bufferutil and utf-8-validate, resolve to absentModule.cjs, which throws on
 *    every require, so ws takes its JavaScript path, as it does on a machine without them. By its absolute path, so a
 *    build in any working folder finds it.
 *  - banner: the require the bundled CommonJS code calls. It loads Node's built-ins only, never the module built-in,
 *    and throws naming any other name, which covers a require whose name the bundler cannot read. Its own import of
 *    the module built-in is banner text, which the metafile does not list. A build that adds banner lines appends
 *    them. */
export const bundleRuntime = {
  alias: { bufferutil: absentModule, 'utf-8-validate': absentModule },
  banner: {
    js: `import{createRequire as ___cr,isBuiltin as ___ib}from"module";const ___rq=___cr(import.meta.url);const require=(name)=>{if(!___ib(name)||${loaderBuiltin}.test(name))throw new Error("harness loads no module by name: "+name);return ___rq(name)};`,
  },
}

/** Whether [code], a file as build-bundle.mjs writes it, starts with bundleRuntime's banner, after its hashbang and
 *  copyright lines where present. The upload checks hold every file they upload to it: the load check cannot run
 *  again on a finished, minified file, and one an older checkout built does not start with this banner. */
export const startsGuarded = (code) => code.startsWith(bundleRuntime.banner.js, /^(#!.*\n)?(\/\*!.*\*\/\n)?/.exec(code)[0].length)

/** What checkBuild needs of a build: its metafile, and esbuild's messages for a require() or import() whose name it
 *  cannot read raised to warnings. esbuild reports those at debug level otherwise; as warnings they reach
 *  result.warnings at every logLevel, silent included. */
export const bundleCheckOptions = {
  metafile: true,
  logOverride: { 'unsupported-require-call': 'warning', 'unsupported-dynamic-import': 'warning' },
}

const unreadableName = new Set(Object.keys(bundleCheckOptions.logOverride))

/** A file as checkBuild names it. esbuild names each file from the build's working folder, so one outside it, such as
 *  a BUNDLE_OUT_DIR elsewhere, would read as a run of ../: it is named by its absolute path instead, resolved from
 *  process.cwd(), the working folder of a build that sets no absWorkingDir, as the release's builds do. */
const shown = (file) => (file.startsWith('../') ? resolve(file) : file)

/** A path to a file in the output's own folder, where the build writes its own files and chunks and the release puts
 *  ./harness-builtin-assets.mjs. A `..` segment leaves that folder, by either slash: Node reads a backslash in an
 *  import's path as a slash. */
const ownFolder = (path) => path.startsWith('./') && !path.split(/[\\/]/).includes('..')

/** Each output's imports a run loads by name: external, and neither a file of the output's own folder nor a Node
 *  built-in other than the module built-in, of any kind (import, require(), import()). An absolute path counts as
 *  one: none is allowed yet. */
export function byNameLoads(metafile) {
  return Object.entries(metafile.outputs).flatMap(([output, { imports }]) => imports
    .filter(({ path, external }) => external && !ownFolder(path) && (!isBuiltin(path) || loaderBuiltin.test(path)))
    .map(({ path }) => ({ output, module: path })))
}

/** Throws one error listing every by-name load and every require() or import() the bundler cannot read, across all
 *  [results], so one run names them all. The same source line in several builds is listed once. */
export function checkBuild(...results) {
  const lines = new Set()
  for (const result of results) {
    if (!result.metafile) throw new Error("checkBuild needs each build's metafile (metafile: true)")
    for (const { output, module } of byNameLoads(result.metafile)) lines.add(`  ${shown(output)}: ${module}`)
    for (const { id, location, text } of result.warnings) {
      if (unreadableName.has(id)) lines.add(`  ${shown(location.file)}:${location.line}: ${text}`)
    }
  }
  if (lines.size) throw new Error(['the bundle loads modules by name (cli/scripts/lib/bundleLoads.mjs):', ...lines].join('\n'))
}

/** One esbuild pass, for checkBuild, over a script the release ships as written (hook/notify.mjs, the status line
 *  script). Every package it imports stays external, so the metafile names it under the script's own path (outfile).
 *  Throws when the pass takes in any file but the script: the release ships the script alone, so a file it imports
 *  is not beside it, and whatever is found at that path would run. Nothing is written. */
export async function shippedAsWritten(file) {
  const result = await build({
    entryPoints: [file],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    write: false,
    outfile: file,
    allowOverwrite: true,
    logLevel: 'silent',
    ...bundleCheckOptions,
  })
  const inputs = Object.keys(result.metafile.inputs)
  if (inputs.length !== 1) throw new Error(`${file} is shipped alone, so it imports no file: its bundle holds ${inputs.map(shown).join(', ')}`)
  return result
}
