/**
 * No variable of the developer's own that names a folder, a file or a program reaches a spec (vitest.setup.ts). One that
 * does names theirs: their engine's home, or their engine itself, which the spec then runs.
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EnvIssue, type EnvField } from '../config/envFields.js'
import '../config/env.js'
import { sourceFiles } from './sourceFiles.js'

const CLI_ROOT = resolve(import.meta.dirname, '../..')
const VITEST = join(CLI_ROOT, 'node_modules', 'vitest', 'vitest.mjs')

// config/env.ts's fields, which it does not export: what it hands to parseEnv as it loads.
const schema = vi.hoisted(() => ({ fields: {} as Record<string, EnvField<unknown>> }))
vi.mock('../config/envFields.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../config/envFields.js')>()
  return { ...real, parseEnv: (...args: Parameters<typeof real.parseEnv>) => { schema.fields = args[0]; return real.parseEnv(...args) } }
})

let root = ''
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'setup-variables-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

/** Runs [test], a test file's source, in a Vitest of its own with vitest.setup.ts, started with [variables] and nothing
 *  else of this shell's: an empty home, and no program on PATH. */
async function runInside(test: string, variables: Record<string, string>): Promise<void> {
  const [home, bin, temp, project] = ['home', 'bin', 'tmp', 'project'].map((name) => {
    mkdirSync(join(root, name))
    return join(root, name)
  })
  writeFileSync(join(project, 'vitest.config.mjs'),
    `export default { test: { globals: true, include: ['*.test.mjs'], setupFiles: [${JSON.stringify(join(CLI_ROOT, 'vitest.setup.ts'))}] } }\n`)
  writeFileSync(join(project, 'inside.test.mjs'), test)
  const systemRoot = process.env.SystemRoot
  const env = { ...(systemRoot ? { SystemRoot: systemRoot } : {}), ...variables, HOME: home, USERPROFILE: home, PATH: bin, TMPDIR: temp, TEMP: temp, TMP: temp }
  await new Promise<void>((done, fail) => {
    execFile(process.execPath, [VITEST, 'run'], { cwd: project, env, timeout: 60_000 },
      (error, stdout, stderr) => error ? fail(new Error(`${error.message}\n${stdout}\n${stderr}`)) : done())
  })
}

/** Variables that name a path, or could, and that a spec may have from outside, each with why. */
const FROM_OUTSIDE: Record<string, string> = {
  HARNESS_PTY_BIN: 'ci.yml, windows.yml and the cli-pty local check name the harness-pty they built: the real host\'s specs '
    + 'run on it; the terminal contract fails without it under RUN_TERMINAL_CONTRACT=1, the others skip',
  HARNESS_SERIAL_BIN: 'windows.yml names the harness-serial.exe it built: serialWindows.spec.ts runs on it and skips without it',
  LOCALAPPDATA: 'Windows\' own variable, which its programs need',
  ADAPTER_COMPUTER_ID: 'an id',
  ADAPTER_GRID_RUNTIME_METADATA_URL: 'an address',
  ADAPTER_RUNTIME_METADATA_URL: 'an address',
  ADAPTER_UPDATE_KEY: 'a key in a manifest',
  ADAPTER_UPDATE_URL: 'an address',
  BACKEND_WS_URL: 'an address',
  CABLE_FW_MANIFEST_URL: 'an address',
  CABLE_STT_PATH: 'the path of an address',
  HARNESS_FS_BROWSE_UNRESTRICTED: 'a switch, \'1\' or unset',
  HARNESS_STORE_REF: 'a git ref',
  HOOK_INSTALL_ENGINES: 'engines\' names',
  ORI_VOICE_ROUTE_MODEL: 'a model\'s name',
  VOICE_ROUTE_MODEL: 'a model\'s name',
  WEB_URL: 'an address',
}

/** Whether [field] can hold a path: what it makes of one is neither refused, nor nothing, nor a number, nor yes or no.
 *  Asked of the field, not of its name: a new one under any name is taken to hold a path until it is listed above. */
function canNameAPath(field: EnvField<unknown>): boolean {
  try {
    return !['undefined', 'number', 'boolean'].includes(typeof field('/a/folder/or/a/file'))
  } catch (error) {
    if (error instanceof EnvIssue) return false
    throw error
  }
}

/** Every variable that can name a path: config/env.ts's fields, what it and envFields.ts read by name (XDG_DATA_HOME,
 *  HARNESS_ENV_FILE), and every HARNESS_*_BIN the source names. */
function pathVariables(): string[] {
  const src = join(CLI_ROOT, 'src')
  const names = (file: string, pattern: RegExp): string[] => [...readFileSync(join(src, file), 'utf8').matchAll(pattern)].map(([, name]) => name)
  const fields = Object.keys(schema.fields).filter((name) => canNameAPath(schema.fields[name]))
  const read = ['config/env.ts', 'config/envFields.ts'].flatMap((file) => names(file, /\benv\.([A-Z][A-Z0-9_]+)/g))
  const programs = sourceFiles(src).filter((file) => file.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(file))
    .flatMap((file) => names(file, /\b(HARNESS_[A-Z0-9_]+_BIN)\b/g))
  return [...new Set([...fields, ...read, ...programs])].sort()
}

describe('vitest.setup.ts', () => {
  // config/loadEnv.ts reads the file either variable names as config/env loads, after the setup took the engines' out.
  it.each(['HARNESS_ENV_FILE', 'DOTENV_CONFIG_PATH'])('leaves a spec no engine from the file %s names', async (name) => {
    const program = join(root, 'fake-engine.mjs'), ran = join(root, 'ran.txt'), envFile = join(root, 'harness.env'), result = join(root, 'result.json')
    writeFileSync(program, `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(ran)}, 'ran\\n')\n`)
    writeFileSync(envFile, `CLAUDE_PATH=${program}\nCODEX_PATH=${program}\n`)
    await runInside(`
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
test('inside', async () => {
  const { env } = await import(${JSON.stringify(join(CLI_ROOT, 'src', 'config', 'env.ts'))})
  const found = { claude: env.CLAUDE_PATH ?? null, codex: process.env.CODEX_PATH ?? null }
  for (const program of Object.values(found)) if (program === ${JSON.stringify(program)}) execFileSync(process.execPath, [program])
  writeFileSync(${JSON.stringify(result)}, JSON.stringify(found))
})
`, { [name]: envFile })

    expect({ ...JSON.parse(readFileSync(result, 'utf8')), ran: existsSync(ran) ? readFileSync(ran, 'utf8') : '' })
      .toEqual({ claude: null, codex: null, ran: '' })
  }, 90_000)

  it('keeps every variable that can name a path from a spec, but those listed with why', async () => {
    const names = pathVariables(), result = join(root, 'result.json')
    // One from each place they are read from, so none of them can go empty unseen.
    expect(names).toEqual(expect.arrayContaining(['CLAUDE_PATH', 'OPENCLAW_HOME', 'HARNESS_ENV_FILE', 'HARNESS_VSCODE_BIN']))
    const outside = Object.fromEntries(names.map((name) => [name, join(root, 'outside', name)]))
    await runInside(`
import { writeFileSync } from 'node:fs'
test('inside', () => {
  const outside = ${JSON.stringify(outside)}
  writeFileSync(${JSON.stringify(result)}, JSON.stringify(Object.keys(outside).filter((name) => process.env[name] === outside[name])))
})
`, outside)

    expect(JSON.parse(readFileSync(result, 'utf8')), 'A variable that reaches a spec and is not listed may hold the developer\'s '
      + 'own path: delete it in vitest.setup.ts, or list it in FROM_OUTSIDE with why.').toEqual(Object.keys(FROM_OUTSIDE).sort())
  }, 90_000)
})
