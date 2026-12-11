/**
 * The specs that guard the core's files (#4903): the gate runs them and measures coverage over every listed file, so
 * it measures what it guards. A spec guards a listed file when it sits beside it or imports it directly for its code;
 * the set is generated into src/architecture.coreSpecs.txt (scripts/gen-core-specs.ts), which local-checks.py also
 * reads to know that a change to one of these specs needs the gate's receipt. The gate checks the file is current
 * as vitest starts it (vitest.core.config.ts), and so does coreSpecs.spec.ts, which PR CI runs.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'
import { CORE_FILES, CORE_SPECS, readPathList } from './coreGate.js'

const SPEC = /\.(spec|test)\.ts$/
/** A spec's own name, and one more part in it (`backendSocket.dsh.spec.ts` guards `backendSocket.ts`), as measured. */
const BESIDE = [/\.(spec|test)\.ts$/, /\.[^./]+\.(spec|test)\.ts$/]
/** The `vi` calls that load a module for a spec: a mock of a listed file runs in its place, so the spec guards it. */
const VI_LOADERS = new Set(['mock', 'doMock', 'importActual'])

/** Every spec under `srcDir` that guards a file of `listed` (both relative to `srcDir`), `/`-separated and sorted. */
export function coreSpecs(srcDir: string, listed: readonly string[]): string[] {
  const root = resolve(srcDir)
  const listedSet = new Set(listed)
  const guarding: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) { walk(path); continue }
      if (!SPEC.test(entry.name)) continue
      const spec = relative(root, path).split(sep).join('/')
      const beside = BESIDE.some((pattern) => listedSet.has(spec.replace(pattern, '.ts')))
      if (beside || imported(root, path).some((file) => listedSet.has(file))) guarding.push(spec)
    }
  }
  walk(root)
  return guarding.sort()
}

/** The file itself: what it is, how it is made and what checks it, then one spec a line. */
export function renderCoreSpecs(specs: readonly string[]): string {
  return [
    `# ${CORE_SPECS}: every spec that guards a file the core's process loads (architecture.coreFiles.txt), one a line,`,
    '# relative to cli/src: the specs beside each listed file and those that import one directly for its code.',
    '# The core\'s gate (npm run test:core) runs them. Generated: run `npx tsx scripts/gen-core-specs.ts` in cli/;',
    '# the gate and src/testing/coreSpecs.spec.ts fail while it is out of date.',
    ...specs,
    '',
  ].join('\n')
}

/**
 * Throws, naming the fix, unless `srcDir`'s committed list is what the generator would write now, read only. A
 * Windows checkout's CRLF line ends read as LF, so it is not stale. The gate read the list as it was, so a stale one
 * passed `npm run test:core` and failed only in PR CI (#5200).
 */
export function assertCoreSpecsCurrent(srcDir: string): void {
  const committed = readFileSync(join(srcDir, CORE_SPECS), 'utf8').replace(/\r\n/g, '\n')
  if (committed !== renderCoreSpecs(coreSpecs(srcDir, readPathList(join(srcDir, CORE_FILES))))) {
    throw new Error(`src/${CORE_SPECS} is out of date: run \`npx tsx scripts/gen-core-specs.ts\` in cli/ and commit it.`)
  }
}

/** The files under `root` a spec loads for their code: `import` and `export … from` but types only, `import()`,
 *  and `vi.mock`, `vi.doMock` and `vi.importActual`, resolved as src/architecture.spec.ts resolves an import. */
function imported(root: string, path: string): string[] {
  const specifiers: string[] = []
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!typeOnly(node)) specifiers.push(node.moduleSpecifier.text)
    } else if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) && loads(node)) {
      specifiers.push(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true))
  const isFile = (candidate: string): boolean => { try { return statSync(candidate).isFile() } catch { return false } }
  const files: string[] = []
  for (const from of specifiers) {
    if (!from.startsWith('.')) continue
    const base = resolve(dirname(path), from)
    const target = [base.replace(/\.js$/, '.ts'), base, `${base}.ts`, join(base, 'index.ts')].find(isFile)
    if (target && target.startsWith(root + sep)) files.push(relative(root, target).split(sep).join('/'))
  }
  return files
}

/** `import type`, an import whose named bindings are all `type`, and `export type … from` load no code. */
function typeOnly(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) return node.isTypeOnly
  const clause = node.importClause
  const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : null
  return !!clause && (clause.isTypeOnly || (!clause.name && !!named && named.length > 0 && named.every((element) => element.isTypeOnly)))
}

/** `import('…')`, and the `vi` calls that load a module. */
function loads(call: ts.CallExpression): boolean {
  if (call.expression.kind === ts.SyntaxKind.ImportKeyword) return true
  const callee = call.expression
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'vi'
    && VI_LOADERS.has(callee.name.text)
}
