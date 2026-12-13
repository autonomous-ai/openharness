import type { BuildResult, Metafile } from 'esbuild'

/** bundleLoads.mjs: what every build of the CLI takes: ws's optional native helpers aliased to a module that throws on
 *  every require, and a banner whose require loads Node's built-ins only, never the module built-in. */
export const bundleRuntime: { alias: Record<string, string>, banner: { js: string } }

/** bundleLoads.mjs: whether [code], a file as build-bundle.mjs writes it, starts with bundleRuntime's banner, after its
 *  hashbang and copyright lines where present. */
export function startsGuarded(code: string): boolean

/** bundleLoads.mjs: what checkBuild needs of a build: its metafile, and a require() or import() whose name the bundler
 *  cannot read raised to a warning. */
export const bundleCheckOptions: {
  metafile: true
  logOverride: { 'unsupported-require-call': 'warning', 'unsupported-dynamic-import': 'warning' }
}

/** bundleLoads.mjs: each output's imports a run loads by name: external, and neither a file of the output's own folder
 *  (./, with no ..) nor a Node built-in other than the module built-in. */
export function byNameLoads(metafile: Metafile): { output: string, module: string }[]

/** bundleLoads.mjs: throws one error listing every by-name load and every require() or import() the bundler cannot
 *  read, across all [results]; returns when there is none. */
export function checkBuild(...results: Pick<BuildResult, 'metafile' | 'warnings'>[]): void

/** bundleLoads.mjs: one esbuild pass, for checkBuild, over a script the release ships as written; rejects when it takes
 *  in any file but the script. Writes nothing. */
export function shippedAsWritten(file: string): Promise<BuildResult>
