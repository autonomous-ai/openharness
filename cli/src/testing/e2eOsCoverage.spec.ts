/**
 * Every e2e file kept off Linux runs in its OS's job, or names why not (#5514). PR CI and the nightly suite run the e2e
 * files on Linux, so a file whose platform gate keeps its tests off Linux runs only where a job of its OS names it: the
 * macOS files in cli-e2e.yml's macOS job (vitest.e2e.macos.config.ts), the Windows files in windows.yml
 * (vitest.e2e.windows.config.ts). A file in neither names why in REASONS. sandbox.e2e.ts went red unseen for a month
 * because no job ran it.
 *
 * `offLinuxPlatforms` reads a file's gates with TypeScript's parser: each `.skipIf(cond)` or `.runIf(cond)` on a
 * `describe`, `it` or `test` chain, its condition evaluated three-valued for each platform. It knows
 * `process.platform === 'x'` and `!== 'x'`, `!`, `&&`, `||`, parentheses and a top-level `const` of the same file;
 * anything else (an environment value, a binary found) is unknown, and an unknown gate keeps no test off Linux. Its
 * limits: a platform read another way (`os.platform()`, a constant imported from another file, an early `return`) is
 * not seen.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import typescript from 'typescript'
import { describe, expect, it } from 'vitest'

// Read through the alias, the package's proxy runs once rather than at every read (architecture.failureLogs.spec.ts).
import ts = typescript

type Platform = 'darwin' | 'win32'

const CLI = join(__dirname, '..', '..')

/** Why a dial eval is in no job: it is a measurement, not a check. */
const EVAL = 'a dial eval measured against a baseline the eval climb rewrites; run by its tester by hand'
/** Why a full-disk file is in no list: e2e (macOS) runs it in its own step. */
const DISKFULL = "its darwin tests need DISKFULL=1 and a disk image; run by e2e (macOS)'s full-disk step"
/** Why a file whose whole run takes over 3 minutes for one darwin test is in no list (on a Mac, 2026-12-15). */
const FILTERED = "its darwin test runs in e2e (macOS)'s own step, filtered with -t"

/** The e2e files kept off Linux that no OS job's config runs, each with why. */
const REASONS: Record<string, string> = {
  'e2e/dialHerdrTerminal.e2e.ts': 'needs a herdr binary; the macOS runner has none and the workflow downloads none',
  'e2e/dialAppEvalIterm.e2e.ts': EVAL,
  'e2e/dialAppEvalChatgpt.e2e.ts': EVAL,
  'e2e/diskfull.e2e.ts': DISKFULL,
  'e2e/updateHostile.e2e.ts': DISKFULL,
  // 238 s whole, 11 s for its darwin test.
  'e2e/dialAppFilter.e2e.ts': FILTERED,
  // 182 s whole, 12 s for its darwin test.
  'e2e/enginehomes.e2e.ts': FILTERED,
  'e2e/dialRex.e2e.ts': "needs the Rex Server app, a Mac app, in the account's home; the macOS runner has none",
  'e2e/deviceHerdrApp.e2e.ts': "needs Herdr Core (herdr-core) in the account's home; the macOS runner has none",
}

/** A file's source by its path in cli/, undefined where there is none. */
type Read = (path: string) => string | undefined

const fromDisk: Read = (path) => existsSync(join(CLI, path)) ? readFileSync(join(CLI, path), 'utf8') : undefined

/** A condition's value on one platform: `undefined` when the file alone cannot tell. */
type Truth = boolean | undefined

function isProcessPlatform(node: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(node) && node.name.text === 'platform'
    && ts.isIdentifier(node.expression) && node.expression.text === 'process'
}

/** [node]'s value on [platform], in Kleene's three-valued logic; [reading] are the constants being read, against a cycle. */
function truth(node: ts.Expression, platform: string, consts: ReadonlyMap<string, ts.Expression>, reading: ReadonlySet<string>): Truth {
  const of = (inner: ts.Expression) => truth(inner, platform, consts, reading)
  if (ts.isParenthesizedExpression(node)) return of(node.expression)
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    const value = of(node.operand)
    return value === undefined ? undefined : !value
  }
  if (ts.isIdentifier(node)) {
    const initializer = consts.get(node.text)
    return initializer && !reading.has(node.text) ? truth(initializer, platform, consts, new Set([...reading, node.text])) : undefined
  }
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

const GATES = new Set(['skipIf', 'runIf'])
const CHAINS = new Set(['describe', 'it', 'test'])

/** The identifier a chain such as `describe.sequential` starts from. */
function chainRoot(node: ts.Expression): string | undefined {
  while (ts.isPropertyAccessExpression(node)) node = node.expression
  return ts.isIdentifier(node) ? node.text : undefined
}

/** The platforms, of macOS and Windows, where a gate that keeps tests off Linux may run them. */
function offLinuxPlatforms(source: string, read: Read = fromDisk): Set<Platform> {
  const file = ts.createSourceFile('e2e.ts', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  const consts = new Map<string, ts.Expression>()
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) consts.set(declaration.name.text, declaration.initializer)
    }
  }
  const platforms = new Set<Platform>()
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isPropertyAccessExpression(node.expression)
      && GATES.has(node.expression.name.text) && CHAINS.has(chainRoot(node.expression.expression) ?? '')) {
      const condition = node.arguments[0]
      const skip = node.expression.name.text === 'skipIf'
      // Off a platform: skipIf's condition is surely true there, or runIf's surely false.
      const off = (platform: string) => truth(condition, platform, consts, new Set()) === skip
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
      expect(uncovered(files, { ...await lists(), reasons: REASONS })).toEqual([])
    })

    it('each listed file exists and is kept off Linux on its platform', async () => {
      const { macos, windows } = await lists()
      for (const file of macos) expect(offLinuxPlatforms(files.get(file) ?? ''), file).toContain('darwin')
      for (const file of windows) expect(offLinuxPlatforms(files.get(file) ?? ''), file).toContain('win32')
      for (const file of Object.keys(REASONS)) expect(offLinuxPlatforms(files.get(file) ?? '').size, file).toBeGreaterThan(0)
    })
  })
})
