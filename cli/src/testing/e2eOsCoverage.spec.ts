/**
 * Every e2e file kept off Linux runs in its OS's job, or names why not (#5514). PR CI and the nightly suite run the e2e
 * files on Linux, so a file whose platform gate keeps its tests off Linux runs only where a job of its OS names it: the
 * macOS files in cli-e2e.yml's macOS job (vitest.e2e.macos.config.ts), the Windows files in windows.yml
 * (vitest.e2e.windows.config.ts). A file in neither names why in REASONS. sandbox.e2e.ts went red unseen for a month
 * because no job ran it.
 *
 * `offLinuxPlatforms` reads a file's gates with TypeScript's parser: each `.skipIf(cond)` or `.runIf(cond)` on a
 * `describe`, `it` or `test` chain, its condition's truth evaluated three-valued for each platform. It knows
 * `process.platform === 'x'` and `!== 'x'`, `!`, `&&`, `||`, `?:`, `null`, parentheses, a top-level `const` of the
 * file or of a file of the suite it imports by name (`rexBinary`, harness/rexSession.ts), and a function called at once
 * as far as its `if (…) return …` lines and last `return` tell; anything else (an environment value, a binary found,
 * any other call such as harness/dialHosts.ts's `dialHost(…)`) is unknown, and an unknown gate keeps no test off Linux.
 * Its limits: a platform read another way (`os.platform()`, inside a function called with arguments, an `if` with braces,
 * a name imported by default, as a namespace or through a re-export, an early `return` in a test) is not seen, nor is a
 * platform's branch inside a test that runs on Linux too; a gate's name that a callback declares again is read as the
 * top-level one.
 *
 * It reads cli-e2e.yml's macOS job too, so a step dropped there, or gated off by its `if:`, fails here: the run of the
 * macOS config, and the `-t` run of each file REASONS filters to its darwin test. The job's own `if:` is not read.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import typescript from 'typescript'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

// Read through the alias, the package's proxy runs once rather than at every read (architecture.failureLogs.spec.ts).
import ts = typescript

type Platform = 'darwin' | 'win32'

const CLI = join(__dirname, '..', '..')

/** Why a dial eval is in no job: it is a measurement, not a check. */
const EVAL = 'a dial eval measured against a baseline the eval climb rewrites; run by its tester by hand'
/** Why a full-disk file is in no list: e2e (macOS) runs it in its own step. */
const DISKFULL = "its darwin tests need DISKFULL=1 and a disk image; run by e2e (macOS)'s full-disk step"
/**
 * Why a file whose whole run takes over 3 minutes for one darwin test, and whose other tests have no darwin branch, is in
 * no list (on a Mac, 2026-12-15).
 */
const FILTERED = "its darwin test runs in e2e (macOS)'s own step, filtered with -t"

/** The e2e files kept off Linux that no OS job's config runs, each with why. */
const REASONS: Record<string, string> = {
  'e2e/dialHerdrTerminal.e2e.ts': 'needs a herdr binary; the macOS runner has none and the workflow downloads none',
  'e2e/dialAppEvalIterm.e2e.ts': EVAL,
  'e2e/dialAppEvalChatgpt.e2e.ts': EVAL,
  'e2e/diskfull.e2e.ts': DISKFULL,
  'e2e/updateHostile.e2e.ts': DISKFULL,
  // 182 s whole, 12 s for its darwin test.
  'e2e/enginehomes.e2e.ts': FILTERED,
  'e2e/dialRex.e2e.ts': "needs the Rex Server app, a Mac app, in the account's home; the macOS runner has none",
  'e2e/deviceHerdrApp.e2e.ts': "needs Herdr Core (herdr-core) in the account's home; the macOS runner has none",
}

/** A file's source by its path in cli/, undefined where there is none. */
type Read = (path: string) => string | undefined

const fromDisk: Read = (path) => existsSync(join(CLI, path)) ? readFileSync(join(CLI, path), 'utf8') : undefined

/** Whether a value is truthy on one platform: `undefined` when the files cannot tell. */
type Truth = boolean | undefined

/** A constant's initializer, with the names of the file that declares it. */
interface Binding { initializer: ts.Expression; scope: Scope }
type Scope = (name: string) => Binding | undefined

/**
 * The names [file] (in [folder]) declares at its top level with `const`, and those it imports by name from a file of the
 * suite (a relative path), each read in the file that declares it. [scopes] holds each file read so far, by path.
 */
function scopeOf(file: ts.SourceFile, folder: string, read: Read, scopes: Map<string, Scope>): Scope {
  const names = new Map<string, () => Binding | undefined>()
  const scope: Scope = (name) => names.get(name)?.()
  for (const statement of file.statements) {
    if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name) && initializer) names.set(name.text, () => ({ initializer, scope }))
      }
    }
    const specifier = ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : ''
    const imported = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined
    if (!specifier.startsWith('.') || !imported || !ts.isNamedImports(imported)) continue
    const path = posix.join(folder, specifier.replace(/\.js$/, '.ts'))
    for (const { name, propertyName } of imported.elements) {
      names.set(name.text, () => {
        if (!scopes.has(path)) {
          const source = read(path)
          scopes.set(path, source === undefined ? () => undefined
            : scopeOf(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS), posix.dirname(path), read, scopes))
        }
        return scopes.get(path)!((propertyName ?? name).text)
      })
    }
  }
  return scope
}

function isProcessPlatform(node: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(node) && node.name.text === 'platform'
    && ts.isIdentifier(node.expression) && node.expression.text === 'process'
}

/** [node]'s truth on [platform], in Kleene's three-valued logic; [reading] are the constants being read, against a cycle. */
function truth(node: ts.Expression, platform: string, scope: Scope, reading: ReadonlySet<ts.Node>): Truth {
  const of = (inner: ts.Expression) => truth(inner, platform, scope, reading)
  if (ts.isParenthesizedExpression(node)) return of(node.expression)
  if (node.kind === ts.SyntaxKind.NullKeyword) return false
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    const value = of(node.operand)
    return value === undefined ? undefined : !value
  }
  if (ts.isIdentifier(node)) {
    const binding = scope(node.text)
    return binding && !reading.has(binding.initializer)
      ? truth(binding.initializer, platform, binding.scope, new Set([...reading, binding.initializer])) : undefined
  }
  if (ts.isConditionalExpression(node)) {
    const condition = of(node.condition), whenTrue = of(node.whenTrue), whenFalse = of(node.whenFalse)
    return condition === undefined ? (whenTrue === whenFalse ? whenTrue : undefined) : condition ? whenTrue : whenFalse
  }
  if (ts.isCallExpression(node)) return node.arguments.length === 0 ? returned(node.expression, platform, scope, reading) : undefined
  if (!ts.isBinaryExpression(node)) return undefined
  const operator = node.operatorToken.kind
  if (operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken) {
    // `&&` is false when either side is, `||` true when either side is; else known only when both are.
    const decides = operator === ts.SyntaxKind.BarBarToken
    const left = of(node.left), right = of(node.right)
    if (left === decides || right === decides) return decides
    return left === undefined || right === undefined ? undefined : !decides
  }
  if (operator !== ts.SyntaxKind.EqualsEqualsEqualsToken && operator !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return undefined
  const named = isProcessPlatform(node.left) && ts.isStringLiteralLike(node.right) ? node.right.text
    : isProcessPlatform(node.right) && ts.isStringLiteralLike(node.left) ? node.left.text : undefined
  if (named === undefined) return undefined
  return (named === platform) === (operator === ts.SyntaxKind.EqualsEqualsEqualsToken)
}

/** The names a binding declares: `a`, or each of `{ a, b: [c] }`. */
function bound(name: ts.BindingName): string[] {
  return ts.isIdentifier(name) ? [name.text]
    : name.elements.flatMap((element) => ts.isOmittedExpression(element) ? [] : bound(element.name))
}

/**
 * The truth of what a function called at once returns (`(() => { … })()`), as far as its `if (…) return …` lines and its
 * last `return` tell: its own names (parameters, constants, functions) are unknown, and so is any other statement; an
 * async function or a generator is truthy. Any other call is unknown.
 */
function returned(callee: ts.Expression, platform: string, scope: Scope, reading: ReadonlySet<ts.Node>): Truth {
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression
  if (!(ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) || !ts.isBlock(callee.body)) return undefined
  // An async function's value is a promise and a generator's an iterator, whatever they return.
  if (callee.asteriskToken || callee.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword)) return true
  const body = callee.body.statements
  const own = new Set([
    ...callee.parameters.flatMap(({ name }) => bound(name)),
    ...body.flatMap((statement) => ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.flatMap(({ name }) => bound(name))
      : (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name ? [statement.name.text] : []),
  ])
  const inner: Scope = (name) => own.has(name) ? undefined : scope(name)
  const value = (expression: ts.Expression | undefined): Truth => expression ? truth(expression, platform, inner, reading) : false
  const from = (index: number): Truth => {
    const statement = body[index]
    // Off its end, it returns undefined.
    if (!statement) return false
    if (ts.isVariableStatement(statement)) return from(index + 1)
    if (ts.isReturnStatement(statement)) return value(statement.expression)
    if (!ts.isIfStatement(statement) || statement.elseStatement || !ts.isReturnStatement(statement.thenStatement)) return undefined
    const condition = value(statement.expression), early = value(statement.thenStatement.expression), rest = from(index + 1)
    return condition === undefined ? (early === rest ? rest : undefined) : condition ? early : rest
  }
  return from(0)
}

const GATES = new Set(['skipIf', 'runIf'])
const CHAINS = new Set(['describe', 'it', 'test'])

/** The identifier a chain such as `describe.sequential` starts from. */
function chainRoot(node: ts.Expression): string | undefined {
  while (ts.isPropertyAccessExpression(node)) node = node.expression
  return ts.isIdentifier(node) ? node.text : undefined
}

/** The platforms, of macOS and Windows, where a gate of an e2e file's [source] that keeps tests off Linux may run them. */
function offLinuxPlatforms(source: string, read: Read = fromDisk): Set<Platform> {
  const file = ts.createSourceFile('e2e.ts', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  const scope = scopeOf(file, 'e2e', read, new Map())
  const platforms = new Set<Platform>()
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isPropertyAccessExpression(node.expression)
      && GATES.has(node.expression.name.text) && CHAINS.has(chainRoot(node.expression.expression) ?? '')) {
      const condition = node.arguments[0]
      const skip = node.expression.name.text === 'skipIf'
      // Off a platform: skipIf's condition is surely true there, or runIf's surely false.
      const off = (platform: string) => truth(condition, platform, scope, new Set()) === skip
      if (off('linux')) for (const platform of ['darwin', 'win32'] as const) if (!off(platform)) platforms.add(platform)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return platforms
}

/** `<file>: <platform>` for each platform a file is kept to that neither its OS's config nor [lists].reasons names. */
function uncovered(files: ReadonlyMap<string, string>, lists: { macos: readonly string[]; windows: readonly string[]; reasons: Readonly<Record<string, string>> }): string[] {
  const listed: Record<Platform, readonly string[]> = { darwin: lists.macos, win32: lists.windows }
  return [...files].flatMap(([file, source]) => Object.hasOwn(lists.reasons, file) ? []
    : [...offLinuxPlatforms(source)].filter((platform) => !listed[platform].includes(file)).map((platform) => `${file}: ${platform}`))
}

/** A step's `if:` that runs it whenever its job runs on: none, or one that only lets an earlier step's failure by. */
const RUNS_ON = new Set(['', 'success()', 'always()', '!cancelled()'])

/**
 * `e2e-macos: <words>` for each run cli-e2e.yml's macOS job lacks in [workflow]: the macOS config's, and a `-t` run of
 * each file [reasons] filters to its darwin test. A step whose `if:` may skip it while the job runs on does not count.
 */
function workflowMisses(workflow: string, reasons: Readonly<Record<string, string>>): string[] {
  type Step = { if?: unknown; run?: unknown }
  const steps = (parse(workflow) as { jobs?: Record<string, { steps?: Step[] }> }).jobs?.['e2e-macos']?.steps
  const runs = (steps ?? []).flatMap((step) => typeof step.run === 'string'
    && RUNS_ON.has(String(step.if ?? '').replace(/^\s*\$\{\{(.*)\}\}\s*$/s, '$1').trim()) ? [step.run.split(/\s+/)] : [])
  const config = runs.some((words) => words.some((word, at) => word === '--config' && words[at + 1] === 'vitest.e2e.macos.config.ts'))
  return [
    ...config ? [] : ['e2e-macos: --config vitest.e2e.macos.config.ts'],
    ...Object.keys(reasons).filter((file) => reasons[file] === FILTERED
      && !runs.some((words) => words.includes(file) && words.includes('-t'))).map((file) => `e2e-macos: ${file} -t`),
  ]
}

describe('the e2e files kept off Linux', () => {
  it('a describe kept to macOS is reported until a list names it', () => {
    const files = new Map([['e2e/a.e2e.ts', "describe.skipIf(process.platform !== 'darwin')('x', () => {})"]])
    expect(uncovered(files, { macos: [], windows: [], reasons: {} })).toEqual(['e2e/a.e2e.ts: darwin'])
    expect(uncovered(files, { macos: ['e2e/a.e2e.ts'], windows: [], reasons: {} })).toEqual([])
    expect(uncovered(files, { macos: [], windows: [], reasons: { 'e2e/a.e2e.ts': 'why' } })).toEqual([])
  })

  it('reads a gate through a constant', () => {
    expect(offLinuxPlatforms("const MAC = process.platform === 'darwin'\ndescribe.skipIf(!MAC)('x', () => {})")).toEqual(new Set(['darwin']))
    expect(offLinuxPlatforms("const ON = process.env.DISKFULL === '1' && process.platform === 'darwin'\ndescribe.skipIf(!ON)('x', () => {})")).toEqual(new Set(['darwin']))
  })

  it('reads a gate through a constant another file of the suite exports', () => {
    const gate = "import { appBinary } from './harness/app.js'\ndescribe.skipIf(!appBinary)('x', () => {})"
    const harness = (source: string): Read => (path) => path === 'e2e/harness/app.ts' ? source : undefined
    // A Mac app's binary, null off macOS: as hcCore.ts's hcBinary and rexSession.ts's rexBinary.
    expect(offLinuxPlatforms(gate, harness([
      'export const appBinary: string | null = (() => {',
      "  if (process.platform !== 'darwin') return null",
      "  const path = join(home, 'app')",
      '  return existsSync(path) ? path : null',
      '})()',
    ].join('\n')))).toEqual(new Set(['darwin']))
    expect(offLinuxPlatforms(gate, harness([
      'export const appBinary = (() => {',
      "  const path = join(home, 'app')",
      "  return process.platform === 'darwin' && existsSync(path) ? path : null",
      '})()',
    ].join('\n')))).toEqual(new Set(['darwin']))
    // A binary Linux may have too is not flagged.
    expect(offLinuxPlatforms(gate, harness("export const appBinary = process.platform === 'win32' ? null : dialHost('app', onPath('app'))"))).toEqual(new Set())
  })

  it('a function called at once is read only as what it returns, with its own names its own', () => {
    // An async function's value is a promise and a generator's an iterator: truthy on every platform.
    for (const callee of ['async () =>', 'async function ()', 'function* ()']) {
      expect(offLinuxPlatforms(`const ON = (${callee} {\n  if (process.platform !== 'darwin') return null\n  return 1\n})()\ndescribe.skipIf(!ON)('x', () => {})`), callee)
        .toEqual(new Set())
    }
    // A parameter or a destructured constant is not the file's constant of the same name.
    for (const callee of ['(MAC) => { return MAC }', "() => {\n  const { MAC } = process.env\n  return MAC\n}"]) {
      expect(offLinuxPlatforms(`const MAC = process.platform === 'darwin'\nconst ON = (${callee})()\ndescribe.skipIf(!ON)('x', () => {})`), callee)
        .toEqual(new Set())
    }
  })

  it('reads a gate with another condition and a chained each', () => {
    expect(offLinuxPlatforms("it.skipIf(process.platform !== 'darwin' || !existsSync(X)).each([1])('x', () => {})")).toEqual(new Set(['darwin']))
  })

  it('a Windows-only test is covered by the Windows config, not the macOS one', () => {
    const files = new Map([['e2e/a.e2e.ts', "it.runIf(process.platform === 'win32')('x', () => {})"]])
    expect(uncovered(files, { macos: ['e2e/a.e2e.ts'], windows: [], reasons: {} })).toEqual(['e2e/a.e2e.ts: win32'])
    expect(uncovered(files, { macos: [], windows: ['e2e/a.e2e.ts'], reasons: {} })).toEqual([])
  })

  it('a gate that runs on Linux is not flagged', () => {
    for (const source of [
      "it.skipIf(process.platform === 'win32')('x', () => {})",
      "it.runIf(['darwin', 'linux'].includes(process.platform))('x', () => {})",
      "describe.runIf(process.env.PERF === '1')('x', () => {})",
      "it.runIf(process.platform !== 'win32')('x', () => {})",
    ]) expect(offLinuxPlatforms(source), source).toEqual(new Set())
  })

  it("the macOS job's workflow runs its config, and each filtered file in a -t step", () => {
    const reasons = { 'e2e/a.e2e.ts': FILTERED, 'e2e/b.e2e.ts': 'why' }
    const workflow = (...runs: string[]) => [
      'jobs:',
      '  e2e-macos:',
      '    steps:',
      '      - run: npm ci',
      ...runs.flatMap((run) => ['      - run: >-', ...run.split('\n').map((line) => `          ${line}`)]),
    ].join('\n')
    const config = 'npx vitest run --config vitest.e2e.macos.config.ts\n--reporter=default'
    const filtered = "npx vitest run --config vitest.e2e.config.ts e2e/a.e2e.ts\n-t 'its darwin test'"
    expect(workflowMisses(workflow(config, filtered), reasons)).toEqual([])
    expect(workflowMisses(workflow(filtered), reasons)).toEqual(['e2e-macos: --config vitest.e2e.macos.config.ts'])
    expect(workflowMisses(workflow(config), reasons)).toEqual(['e2e-macos: e2e/a.e2e.ts -t'])
    expect(workflowMisses(workflow(config, 'npx vitest run --config vitest.e2e.config.ts e2e/a.e2e.ts'), reasons))
      .toEqual(['e2e-macos: e2e/a.e2e.ts -t'])
  })

  it('a step whose if: may skip it while the job runs on does not count', () => {
    const step = (condition: string, run: string) => ['      - if: ' + condition, '        run: ' + run]
    const workflow = (condition: string) => ['jobs:', '  e2e-macos:', '    steps:',
      ...step(condition, 'npx vitest run --config vitest.e2e.macos.config.ts')].join('\n')
    for (const condition of ['${{ !cancelled() }}', 'always()', 'success()']) expect(workflowMisses(workflow(condition), {}), condition).toEqual([])
    for (const condition of ['false', '${{ false }}', "${{ github.event_name == 'schedule' }}", 'failure()']) {
      expect(workflowMisses(workflow(condition), {}), condition).toEqual(['e2e-macos: --config vitest.e2e.macos.config.ts'])
    }
  })

  describe('in this tree', () => {
    const files = new Map(readdirSync(join(CLI, 'e2e')).filter((name) => name.endsWith('.e2e.ts')).sort()
      .map((name) => [`e2e/${name}`, readFileSync(join(CLI, 'e2e', name), 'utf8')]))
    // The configurations are outside tsconfig's rootDir (src), so they are loaded untyped, as testNode.spec.ts does.
    type Config = { default: { test: { include: string[] } } }
    const lists = async () => ({
      macos: (await import('../../vitest.e2e.macos.config.js' as string) as Config).default.test.include,
      windows: (await import('../../vitest.e2e.windows.config.js' as string) as Config).default.test.include,
    })

    it('every e2e file kept off Linux runs in its OS job or names why', async () => {
      expect(uncovered(files, { ...await lists(), reasons: REASONS }),
        'name each in vitest.e2e.macos.config.ts, vitest.e2e.windows.config.ts or REASONS').toEqual([])
    })

    it("cli-e2e.yml's macOS job runs the macOS config and each filtered file's -t step", () => {
      expect(workflowMisses(readFileSync(join(CLI, '..', '.github', 'workflows', 'cli-e2e.yml'), 'utf8'), REASONS),
        "add the step to cli-e2e.yml's e2e-macos job").toEqual([])
    })

    it('each listed file exists and is kept off Linux on its platform', async () => {
      const { macos, windows } = await lists()
      for (const file of macos) expect(offLinuxPlatforms(files.get(file) ?? ''), file).toContain('darwin')
      for (const file of windows) expect(offLinuxPlatforms(files.get(file) ?? ''), file).toContain('win32')
      for (const file of Object.keys(REASONS)) expect(offLinuxPlatforms(files.get(file) ?? '').size, file).toBeGreaterThan(0)
    })
  })
})
