/**
 * The known-line check (#5378): a person-facing error line is made one way, a known line chosen by its kind from an
 * area's table (lib/knownLine.ts). This spec reads the source, not the lines: a walk over `(path, text)` pairs, syntax
 * only (`ts.createSourceFile`, no type checker), so its fixtures are strings and one case reads the real cli/src
 * (docs/plans/2026-12-15-known-line-check-design.md).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, posix, relative, sep } from 'node:path'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

import { DeviceLine } from '../cable/deviceLine.js'
import { answerFailure, KIND_OF_CODE, SHARED_MACHINE_LINES } from '../services/sharedMachines.js'
import { CORE_FILES, readPathList } from '../testing/coreGate.js'
import { AccountLine } from './accountLine.js'
import { BackendLine } from './backendLine.js'
import { GatewayError } from './connectors/gateway.js'
import { SignInError } from './connectors/oauth.js'
import { ConnectorError } from './connectors/store.js'
import { EngineSignInLine } from './engineSignIn.js'
import { KnownLine } from './knownLine.js'
import { LoginLine } from './loginCallback.js'
import type { PortFailure } from './sharedMachinesPort.js'

/** One source file: its path relative to cli/src, `/`-separated, and its text. */
interface Source { path: string; text: string }

type Rule = 'table' | 'table-uninitialized' | 'table-assigned' | 'table-argument' | 'direct-known-line' | 'known-line-constructor' | 'value-reference' | 'known-line-class' | 'unlisted-subclass' | 'port-failure'
  | 'shown-type' | 'logged-line'

/** A rule broken at `'<path>:<line>'`. */
interface Finding { at: string; rule: Rule }

interface Walked { findings: Finding[]; knownLineClasses: string[]; constructions: Record<string, string[]>; tables: number; tableArguments: number }

/** What each real-tree failure prints. */
const WHY: Record<Rule, string> = {
  table: 'A KnownLines table is words written here: string literals, or a spread of another table by name.',
  'table-uninitialized': 'A KnownLines declaration is given its table where it is declared, so its words are checked there.',
  'table-assigned': 'A table and a KnownLines parameter keep the words they were given: never assign them.',
  'table-argument': 'Pass a KnownLines table by its name (a const at a module\'s top, typed KnownLines), or to lineOf the function\'s own KnownLines parameter.',
  'direct-known-line': 'A line is always an area\'s: make it through a KnownLine subclass.',
  'known-line-constructor': 'A direct KnownLine subclass has a constructor of its own whose super gives its table: with none, any caller passes its own words as the table.',
  'value-reference': 'Use KnownLine, lineOf and a class #5378 has not folded only by name: new X(…), lineOf(…), extends X, instanceof X, an import or export, or a type; a namespace that holds one only as ns.x or in a type, and never import() it or export * as it. An alias, a cast, an argument or a property hides a line from this check.',
  'known-line-class': 'Declare a known-line class by name at a module\'s top, so FOLDED can list it.',
  'unlisted-subclass': 'A subclass of a class #5378 has not folded: declare it by name at a module\'s top and list it in NOT_FOLDED with its count.',
  'port-failure': 'PortFailure carries a status and a code, never words: its line is chosen by the code (services/sharedMachines.ts).',
  'shown-type': 'Shown is made only by shownPart (lib/knownLine.ts): name Shown or Fill, or a type of this file made of them, only to type a parameter, a variable, a property or a return, or in a type of this file it does not export; never in a cast, a satisfies, a type argument, a type parameter or a class\'s heritage, each of which would make one of any string.',
  'logged-line': 'A messages line\'s parts are for the person\'s screen: a log names its code or kind, never .message, .detail, .fill, lineOf(…), shownLine(…) or the caught error itself.',
}

/** Every known-line class: its prototype reaches KnownLine, and the walk finds no other. */
const FOLDED = { KnownLine, DeviceLine, BackendLine, AccountLine, LoginLine, EngineSignInLine, ConnectorError, GatewayError, SignInError }

/**
 * Classes #5378 has not folded yet: their free-text constructions, counted, may only go down. Each is named by where
 * it is declared, so a class of the same name elsewhere is another class. Counted on main e2131baf46; a fold lowers its
 * class to 0 and moves it to FOLDED.
 */
const NOT_FOLDED: Readonly<Record<string, { module: string; count: number }>> = {}

const SRC = join(__dirname, '..')

/** Where a name is declared: its module, relative to cli/src, and its name there. */
interface Origin { module: string; name: string }

/** `KnownLine`, `lineOf` and `KnownLines` are these only when they come from here: other modules have a `lineOf`. */
const KNOWN_LINE_MODULE = 'lib/knownLine.ts'

/** One source, parsed, with the names it binds at its top. */
interface Parsed {
  path: string
  file: ts.SourceFile
  /** Each name an import binds: a named import's origin (re-exports not yet followed), or a namespace's module. */
  imports: Map<string, Origin | { namespace: string }>
  /** The names the file declares at its top. */
  declares: Set<string>
  /** Each name the file exports from elsewhere, under another name or as its default, and what it names. */
  exports: Map<string, Origin>
  /** The modules it re-exports whole (`export * from`). */
  stars: string[]
}

/** [specifier] as a module relative to cli/src: `.js` is its `.ts`; a package stays as it is. */
function moduleOf(importer: string, specifier: string): string {
  return specifier.startsWith('.') ? posix.join(posix.dirname(importer), specifier).replace(/\.js$/, '.ts') : specifier
}

function parse({ path, text }: Source): Parsed {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const parsed: Parsed = { path, file, imports: new Map(), declares: new Set(), exports: new Map(), stars: [] }
  const bind = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) parsed.declares.add(name.text)
    else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bind(element.name)
  }
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.importClause) {
      const module = moduleOf(path, statement.moduleSpecifier.text)
      const { name, namedBindings } = statement.importClause
      if (name) parsed.imports.set(name.text, { module, name: 'default' })
      if (namedBindings && ts.isNamespaceImport(namedBindings)) parsed.imports.set(namedBindings.name.text, { namespace: module })
      else for (const element of namedBindings?.elements ?? [])
        parsed.imports.set(element.name.text, { module, name: (element.propertyName ?? element.name).text })
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) bind(declaration.name)
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)
      || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement)) && statement.name) {
      parsed.declares.add(statement.name.text)
      // `export default class X`: a default import of the module is X.
      if (ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword))
        parsed.exports.set('default', { module: path, name: statement.name.text })
    }
  }
  // After the imports: `import { a }` then `export { a }` or `export default a` names the import's origin.
  const local = (name: string): Origin => {
    const imported = parsed.imports.get(name)
    return imported && !('namespace' in imported) ? imported : { module: path, name }
  }
  for (const statement of file.statements) {
    if (ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression)) parsed.exports.set('default', local(statement.expression.text))
    if (!ts.isExportDeclaration(statement)) continue
    const from = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
      ? moduleOf(path, statement.moduleSpecifier.text) : undefined
    if (!statement.exportClause) {
      if (from) parsed.stars.push(from)
    } else if (ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) {
        const name = (element.propertyName ?? element.name).text
        parsed.exports.set(element.name.text, from ? { module: from, name } : local(name))
      }
    }
  }
  return parsed
}

/** The node's 1-based line, as a finding names it. */
function lineAt(parsed: Parsed, node: ts.Node): string {
  return `${parsed.path}:${parsed.file.getLineAndCharacterOfPosition(node.getStart(parsed.file)).line + 1}`
}

/** [expression] with its parentheses taken off. */
function bare(expression: ts.Expression): ts.Expression {
  let inner = expression
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression
  return inner
}

/** Whether [id] is a name a node declares, a key or a property's name, not a reference. A shorthand is a reference. */
function isName(id: ts.Identifier): boolean {
  const parent: ts.Node & { name?: ts.Node; propertyName?: ts.Node } = id.parent
  if (ts.isShorthandPropertyAssignment(parent)) return false
  return parent.name === id || parent.propertyName === id || (ts.isQualifiedName(parent) && parent.right === id)
}

/** [origin] as the lists name it: `'<module>#<name>'`. */
const keyOf = (origin: Origin): string => `${origin.module}#${origin.name}`

/** [expression] with its parentheses and casts taken off, and the casts it went through, outermost first. */
function unwrap(expression: ts.Expression): { inner: ts.Expression; casts: ts.Expression[] } {
  const casts: ts.Expression[] = []
  let inner = expression
  for (;;) {
    if (ts.isParenthesizedExpression(inner)) inner = inner.expression
    else if (ts.isAsExpression(inner) || ts.isSatisfiesExpression(inner) || ts.isTypeAssertionExpression(inner)) {
      casts.push(inner)
      inner = inner.expression
    } else return { inner, casts }
  }
}

/**
 * The known-line check over [sources]: each a path relative to cli/src and its text, so a fixture is a string. Syntax
 * only: a name is matched by where it is declared, through imports, aliases, namespaces and re-exports among
 * [sources]; a module outside them is taken at its word. [notFolded] names each class not folded yet as
 * `'<module>#<name>'`, where it is declared.
 */
function walk(sources: readonly Source[], notFolded: readonly string[]): Walked {
  const files = new Map(sources.map((source) => [source.path, parse(source)]))

  /** [origin] followed through the re-exports of the modules among [sources]. */
  const follow = (origin: Origin, seen = new Set<string>()): Origin => {
    const key = keyOf(origin)
    const file = files.get(origin.module)
    if (!file || seen.has(key)) return origin
    seen.add(key)
    const exported = file.exports.get(origin.name)
    if (exported) return follow(exported, seen)
    if (file.declares.has(origin.name)) return origin
    for (const star of file.stars) {
      const found = follow({ module: star, name: origin.name }, seen)
      if (files.get(found.module)?.declares.has(found.name)) return found
    }
    return origin
  }

  /** Where the name [node] (`Name`, `ns.Name` or the type `ns.Name`) of [file] is declared, as the file's top sees it. */
  const originOf = (file: Parsed, node: ts.Node): Origin | null => {
    if (ts.isIdentifier(node)) {
      const imported = file.imports.get(node.text)
      if (imported) return 'namespace' in imported ? null : follow(imported)
      return file.declares.has(node.text) ? { module: file.path, name: node.text } : null
    }
    const [left, right] = ts.isPropertyAccessExpression(node) ? [node.expression, node.name]
      : ts.isQualifiedName(node) ? [node.left, node.right] : []
    if (!left || !right || !ts.isIdentifier(left) || !ts.isIdentifier(right)) return null
    const imported = file.imports.get(left.text)
    return imported && 'namespace' in imported ? follow({ module: imported.namespace, name: right.text }) : null
  }
  const isKnown = (origin: Origin | null, name: string): boolean => origin?.module === KNOWN_LINE_MODULE && origin.name === name
  const isKnownLines = (file: Parsed, type: ts.TypeNode | undefined): boolean =>
    !!type && ts.isTypeReferenceNode(type) && isKnown(originOf(file, type.typeName), 'KnownLines')
  const isTableCast = (file: Parsed, node: ts.Node): boolean =>
    (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) && isKnownLines(file, node.type)

  /**
   * The nearest binding of [id], up its scopes: a function-like's parameter, a name declared inside (`'local'`), or at
   * the file's top its origin (null when the file binds none). A near-copy of architecture.spec.ts's `shadowed`, not
   * shared with it: that one walks the core's files for a global, this one the files outside the core for a binding.
   */
  const bindingOf = (file: Parsed, id: ts.Identifier): { parameter: ts.ParameterDeclaration } | 'local' | Origin | null => {
    const binds = (binding: ts.BindingName): boolean => (ts.isIdentifier(binding) ? binding.text === id.text
      : binding.elements.some((element) => !ts.isOmittedExpression(element) && binds(element.name)))
    const declares = (statements: ts.NodeArray<ts.Statement>): boolean => statements.some((statement) =>
      (ts.isVariableStatement(statement) && statement.declarationList.declarations.some((declaration) => binds(declaration.name)))
      || ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement))
        && statement.name?.text === id.text))
    // A `var` in an inner block is the whole function's, and one of a parameter's name is that parameter, given new words.
    const hoists = (scope: ts.SignatureDeclaration): boolean => {
      let found = false
      const look = (node: ts.Node): void => {
        if (found || ts.isFunctionLike(node) || ts.isClassLike(node)) return
        if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)
          && node.declarations.some((declaration) => binds(declaration.name))) found = true
        else ts.forEachChild(node, look)
      }
      const body = 'body' in scope ? scope.body : undefined
      if (body) ts.forEachChild(body, look)
      return found
    }
    for (let scope = id.parent; scope; scope = scope.parent) {
      if (ts.isSourceFile(scope)) return originOf(file, id)
      if (ts.isFunctionLike(scope)) {
        if (hoists(scope)) return 'local'
        const parameter = scope.parameters.find((candidate) => binds(candidate.name))
        if (parameter) return { parameter }
      }
      if ((ts.isBlock(scope) || ts.isModuleBlock(scope)) && declares(scope.statements)) return 'local'
      if (ts.isCaseBlock(scope) && scope.clauses.some((clause) => declares(clause.statements))) return 'local'
      if ((ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)) && scope.initializer
        && ts.isVariableDeclarationList(scope.initializer) && scope.initializer.declarations.some((declaration) => binds(declaration.name))) return 'local'
      if (ts.isCatchClause(scope) && scope.variableDeclaration && binds(scope.variableDeclaration.name)) return 'local'
    }
    return null
  }
  /** Whether [node] is `ns.Name` whose `ns` is bound below the file's top (a parameter, a local), so not the namespace. */
  const shadowsNamespace = (file: Parsed, node: ts.Expression): boolean =>
    ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && bindingOf(file, node.expression) !== null
  /** Where the callee or base class [node] is declared: a name by its nearest binding, `ns.Name` by its namespace. */
  const resolve = (file: Parsed, node: ts.Expression): Origin | null => {
    if (!ts.isIdentifier(node)) return shadowsNamespace(file, node) ? null : originOf(file, node)
    const binding = bindingOf(file, node)
    return binding && binding !== 'local' && !('parameter' in binding) ? binding : null
  }

  /** Whether [callee] is lib/knownLine.ts's [name]: the file's top first, as walking the scopes of every call is slow. */
  const isKnownCallee = (file: Parsed, callee: ts.Expression, name: string): boolean =>
    isKnown(originOf(file, callee), name) && isKnown(resolve(file, callee), name)

  const notFoldedKeys = new Set(notFolded)
  const constructions: Record<string, string[]> = {}
  const findings: Finding[] = []

  // KnownLine, lineOf and each class not folded yet are used only by name, where the walk sees them: an alias, a cast,
  // an argument or a property would make a line, or count none, out of its sight. As architecture.spec.ts's rule for
  // the global `fetch` (its `named` and `inType`), a reference is any use but a declared name.
  const KNOWN_LINE = `${KNOWN_LINE_MODULE}#KnownLine`
  const LINE_OF = `${KNOWN_LINE_MODULE}#lineOf`
  const guarded = new Set([KNOWN_LINE, LINE_OF, ...notFolded])
  /** Whether [module] holds a guarded name: one is declared there, an export of it follows to one, or an `export *`
   *  source of it holds one. A namespace or an import() of it reaches that name by a property the walk cannot follow.
   *  Not cached: an answer found inside a circle of `export *`, cut short where the circle closed, is not the module's. */
  const guardedModules = new Set([...guarded].map((key) => key.slice(0, key.lastIndexOf('#'))))
  const holds = (module: string, seen = new Set<string>()): boolean => {
    if (seen.has(module)) return false
    seen.add(module)
    const file = files.get(module)
    return guardedModules.has(module) || (!!file && ([...file.exports.values()].some((origin) => guarded.has(keyOf(follow(origin))))
      || file.stars.some((star) => holds(star, seen))))
  }
  /** Whether [id] names the local a local export (`export { ns }`, no `from`) exports, which isName takes for a declared name. */
  const isLocalExportName = (id: ts.Identifier): boolean => ts.isExportSpecifier(id.parent) && !id.parent.parent.parent.moduleSpecifier
    && (id.parent.propertyName ?? id.parent.name) === id
  /** A finding when the namespace import [id] of a module that holds a guarded name, not shadowed, is used but as
   *  `ns.x` or in a type: `const { X } = ns`, `ns['X']`, `import X = ns.X` and `export { ns }` hide a line. */
  const checkNamespace = (file: Parsed, id: ts.Identifier): void => {
    const imported = file.imports.get(id.text)
    if (!imported || !('namespace' in imported) || !holds(imported.namespace)) return
    if ((ts.isPropertyAccessExpression(id.parent) && id.parent.expression === id) || inType(id) || bindingOf(file, id) !== null) return
    findings.push({ at: lineAt(file, id), rule: 'value-reference' })
  }
  /** Whether [node] is in a type node, or in an interface's `extends`, below its nearest statement. A class's `extends`
   *  and `implements` are not types here: byName takes them by name. */
  const inType = (node: ts.Node): boolean => {
    for (let up = node.parent; up && !ts.isStatement(up); up = up.parent) {
      if (ts.isExpressionWithTypeArguments(up)) return ts.isHeritageClause(up.parent) && !ts.isClassLike(up.parent.parent)
      if (ts.isTypeNode(up)) return true
    }
    return false
  }
  /** Whether the reference [ref] to [key] is by name: `new X(…)` (or lineOf's call) in parentheses at most, `extends X`
   *  or `implements X`, `instanceof X`, an export of it, or a type. */
  const byName = (ref: ts.Expression, key: string): boolean => {
    let top: ts.Node = ref
    while (ts.isParenthesizedExpression(top.parent)) top = top.parent
    if (ts.isNewExpression(top.parent) && top.parent.expression === top) return key !== LINE_OF
    if (ts.isCallExpression(top.parent) && top.parent.expression === top) return key === LINE_OF
    const parent = ref.parent
    return (ts.isExpressionWithTypeArguments(parent) && ts.isHeritageClause(parent.parent))
      || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword && parent.right === ref)
      || ts.isExportAssignment(parent) || inType(ref)
  }
  /** A finding when [node] refers to a guarded name other than by name: the file's top first, as walking the scopes of
   *  every name is slow. */
  const checkReference = (file: Parsed, node: ts.Identifier | ts.PropertyAccessExpression): void => {
    const top = originOf(file, node)
    if (!top || !guarded.has(keyOf(top)) || byName(node, keyOf(top))) return
    const origin = resolve(file, node)
    if (origin && guarded.has(keyOf(origin))) findings.push({ at: lineAt(file, node), rule: 'value-reference' })
  }

  // Pass 1: every table site, and the table names: a const at a module's top, annotated KnownLines (a cast or a
  // satisfies is a site, never a name: it holds whatever it casts). A parameter is never a site: a function that takes
  // a table is given one (the named residual, design), and its default is checked as one. The classes with a base, the
  // calls that make a line and the assignments to a name are kept for the passes after it. Each new of a class not
  // folded yet is counted under its own name.
  const sites: Array<{ file: Parsed; node: ts.Node; value: ts.Expression }> = []
  const defaults: Array<{ file: Parsed; node: ts.ParameterDeclaration; value: ts.Expression }> = []
  const tableSites = new Set<string>()
  const parameterNames = new Set<string>()
  const classes: Array<{ file: Parsed; node: ts.ClassLikeDeclaration }> = []
  const calls: Array<{ file: Parsed; node: ts.CallExpression | ts.NewExpression }> = []
  const assignments: Array<{ file: Parsed; node: ts.Node; target: ts.Identifier }> = []
  /** Each type reference and heritage clause's type, with the name it gives, for the Shown pass. */
  const typeReferences: Array<{ file: Parsed; node: ts.Node; name: ts.Node }> = []
  /** Each name [target] assigns, through array and object patterns, their defaults and rests, each once: a pattern's
   *  default (`[a = b] = c`) is an assignment of its own, which the walk also visits. */
  const assigned = new Set<ts.Identifier>()
  const assign = (file: Parsed, node: ts.Node, target: ts.Expression): void => {
    const inner = bare(target)
    if (ts.isIdentifier(inner)) {
      if (!assigned.has(inner)) assignments.push({ file, node, target: inner })
      assigned.add(inner)
    } else if (ts.isArrayLiteralExpression(inner)) for (const element of inner.elements) assign(file, node, element)
    else if (ts.isObjectLiteralExpression(inner)) {
      for (const member of inner.properties) {
        if (ts.isShorthandPropertyAssignment(member)) assign(file, node, member.name)
        else if (ts.isPropertyAssignment(member)) assign(file, node, member.initializer)
        else if (ts.isSpreadAssignment(member)) assign(file, node, member.expression)
      }
    } else if (ts.isSpreadElement(inner)) assign(file, node, inner.expression)
    else if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.EqualsToken) assign(file, node, inner.left)
  }
  for (const file of files.values()) {
    const visit = (node: ts.Node): void => {
      if (ts.isTypeReferenceNode(node)) typeReferences.push({ file, node, name: node.typeName })
      else if (ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(node.parent)) typeReferences.push({ file, node, name: node.expression })
      if ((ts.isIdentifier(node) && !isName(node)) || (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)))
        checkReference(file, node)
      if (ts.isIdentifier(node) && (!isName(node) || isLocalExportName(node))) checkNamespace(file, node)
      if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamespaceExport(node.exportClause) && node.moduleSpecifier
        && ts.isStringLiteral(node.moduleSpecifier) && holds(moduleOf(file.path, node.moduleSpecifier.text)))
        findings.push({ at: lineAt(file, node), rule: 'value-reference' })
      if (ts.isClassLike(node) && node.heritageClauses) classes.push({ file, node })
      else if (ts.isCallExpression(node)) {
        const callee = bare(node.expression)
        const [specifier] = node.arguments
        if (callee.kind === ts.SyntaxKind.ImportKeyword && specifier && ts.isStringLiteralLike(specifier) && holds(moduleOf(file.path, specifier.text)))
          findings.push({ at: lineAt(file, node), rule: 'value-reference' })
        if (callee.kind === ts.SyntaxKind.SuperKeyword || isKnownCallee(file, callee, 'lineOf')) calls.push({ file, node })
      } else if (ts.isNewExpression(node)) {
        const callee = bare(node.expression)
        if (isKnownCallee(file, callee, 'KnownLine')) calls.push({ file, node })
        else {
          // The file's top first, as walking the scopes of every new is slow; then the nearest binding, so a local class
          // of the same name is not counted.
          const top = originOf(file, callee)
          const key = top && keyOf(top)
          const origin = key && notFoldedKeys.has(key) ? resolve(file, callee) : null
          if (origin && keyOf(origin) === key) (constructions[origin.name] ??= []).push(lineAt(file, node))
        }
      } else if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
        && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        assign(file, node, node.left)
      } else if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) {
        assign(file, node, node.initializer)
      } else if (ts.isParameter(node) && isKnownLines(file, node.type)) {
        if (ts.isIdentifier(node.name)) parameterNames.add(node.name.text)
        if (node.initializer) defaults.push({ file, node, value: bare(node.initializer) })
      }
      if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) {
        const { inner, casts } = node.initializer ? unwrap(node.initializer) : { inner: undefined, casts: [] }
        if (isKnownLines(file, node.type) || casts.some((cast) => isTableCast(file, cast))) {
          if (!inner) findings.push({ at: lineAt(file, node), rule: 'table-uninitialized' })
          else sites.push({ file, node, value: inner })
          if (ts.isVariableDeclaration(node) && isKnownLines(file, node.type) && ts.isIdentifier(node.name)
            && (ts.getCombinedNodeFlags(node) & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const && ts.isSourceFile(node.parent.parent.parent))
            tableSites.add(`${file.path}#${node.name.text}`)
          // The casts of a declaration's own initializer are checked once, as that declaration.
          visit(node.name)
          if (inner) visit(inner)
          return
        }
      } else if (isTableCast(file, node)) {
        const { inner } = unwrap(node as ts.Expression)
        sites.push({ file, node, value: inner })
        visit(inner)
        return
      }
      ts.forEachChild(node, visit)
    }
    visit(file.file)
  }

  // Pass 2: a table is an object literal of string literals, and spreads of other tables by name; a KnownLines
  // parameter's default is one, or a table by name (messages/sharedTabs.ts:165).
  const isTableName = (file: Parsed, node: ts.Expression): boolean => {
    const origin = ts.isIdentifier(node) ? bindingOf(file, node)
      : ts.isPropertyAccessExpression(node) && !shadowsNamespace(file, node) ? originOf(file, node) : null
    return !!origin && origin !== 'local' && !('parameter' in origin) && tableSites.has(keyOf(origin))
  }
  const isTable = (file: Parsed, value: ts.Expression): boolean =>
    ts.isObjectLiteralExpression(value) && value.properties.every((member) => ts.isPropertyAssignment(member)
      ? !ts.isComputedPropertyName(member.name)
        && (ts.isStringLiteral(member.initializer) || ts.isNoSubstitutionTemplateLiteral(member.initializer))
      : ts.isSpreadAssignment(member) && isTableName(file, member.expression))
  for (const { file, node, value } of sites) if (!isTable(file, value)) findings.push({ at: lineAt(file, node), rule: 'table' })
  for (const { file, node, value } of defaults)
    if (!isTableName(file, value) && !isTable(file, value)) findings.push({ at: lineAt(file, node), rule: 'table' })
  // A table, or a KnownLines parameter, is never given other words after it is declared. The names first, as walking
  // the scopes of every assignment is slow.
  for (const { file, node, target } of assignments) {
    const top = originOf(file, target)
    if (!parameterNames.has(target.text) && !(top && tableSites.has(keyOf(top)))) continue
    const binding = bindingOf(file, target)
    if (binding && binding !== 'local' && ('parameter' in binding ? isKnownLines(file, binding.parameter.type) : tableSites.has(keyOf(binding))))
      findings.push({ at: lineAt(file, node), rule: 'table-assigned' })
  }

  // Pass 3: the known-line classes, each a class whose base is KnownLine or one found already, to a fixed point.
  const knownKeys = new Set([KNOWN_LINE])
  const knownClasses = new Set<ts.ClassLikeDeclaration>()
  const bases = classes.map(({ file, node }) => {
    const base = node.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression
    const origin = base ? resolve(file, base) : null
    return { file, node, base: origin && keyOf(origin) }
  })
  // A subclass of a class not folded yet is listed in [notFolded] by where it is declared, so its constructions are
  // counted too; one inside a function never is.
  for (const { file, node, base } of bases) {
    const own = node.name && ts.isSourceFile(node.parent) ? `${file.path}#${node.name.text}` : null
    if (base && notFoldedKeys.has(base) && !(own && notFoldedKeys.has(own)))
      findings.push({ at: lineAt(file, node), rule: 'unlisted-subclass' })
  }
  for (let grew = true; grew;) {
    grew = false
    for (const { file, node, base } of bases) {
      if (knownClasses.has(node) || !base || !knownKeys.has(base)) continue
      knownClasses.add(node)
      if (node.name && ts.isSourceFile(node.parent)) knownKeys.add(`${file.path}#${node.name.text}`)
      grew = true
    }
  }

  // Pass 4: a line's table argument is a table by name (a cast is not a table: it holds whatever it casts), or for
  // lineOf the nearest function's own KnownLines parameter; KnownLine is made only through a subclass's super.
  const nearestFunction = (node: ts.Node): ts.Node | undefined => {
    for (let up = node.parent; up; up = up.parent) if (ts.isFunctionLike(up)) return up
    return undefined
  }
  const isTableArgument = (file: Parsed, call: ts.CallExpression | ts.NewExpression, parameter: boolean): boolean => {
    const argument = call.arguments?.[0] && bare(call.arguments[0])
    if (!argument) return false
    if (isTableName(file, argument)) return true
    const binding = parameter && ts.isIdentifier(argument) ? bindingOf(file, argument) : null
    return !!binding && binding !== 'local' && 'parameter' in binding
      && binding.parameter.parent === nearestFunction(call) && isKnownLines(file, binding.parameter.type)
  }
  // A super takes a table only in a class whose base is KnownLine itself: a deeper subclass's super takes its base's
  // arguments, which that base's own super turned into a table.
  const baseOf = new Map(bases.map(({ node, base }) => [node, base]))
  const extendsKnownLine = (node: ts.Node): boolean => {
    for (let up = node.parent; up; up = up.parent) if (ts.isClassLike(up)) return baseOf.get(up) === KNOWN_LINE
    return false
  }
  // A direct subclass with no constructor of its own takes its caller's arguments as KnownLine's: any caller's table.
  for (const { file, node, base } of bases)
    if (base === KNOWN_LINE && !node.members.some((member) => ts.isConstructorDeclaration(member) && member.body))
      findings.push({ at: lineAt(file, node), rule: 'known-line-constructor' })
  // [calls] holds each new KnownLine, each lineOf and each super.
  let tableArguments = 0
  for (const { file, node } of calls) {
    const isSuper = node.expression.kind === ts.SyntaxKind.SuperKeyword
    if (isSuper && !extendsKnownLine(node)) continue
    // Counted, so a change to how the walk reads cannot quietly find nothing (the real tree's case).
    tableArguments++
    if (ts.isNewExpression(node)) findings.push({ at: lineAt(file, node), rule: 'direct-known-line' })
    if (!isTableArgument(file, node, !isSuper)) findings.push({ at: lineAt(file, node), rule: 'table-argument' })
  }
  // FOLDED lists a known-line class by its name, so one with none, or one inside a function, fails.
  const knownLineClasses: string[] = []
  for (const { file, node } of bases) {
    if (!knownClasses.has(node)) continue
    if (node.name && ts.isSourceFile(node.parent)) knownLineClasses.push(node.name.text)
    else findings.push({ at: lineAt(file, node), rule: 'known-line-class' })
  }

  // Pass 5: Shown is made only by shownPart, its one cast (lib/knownLine.ts). Anywhere else Shown and Fill only type a
  // parameter, a variable, a property or a return, which take a Shown made already. A cast, a satisfies, a type argument
  // (`id<Shown>('x')`), a type parameter or a class's heritage would make one of any string. A type alias or an
  // interface made of them is one more such name, held to the same rule: so it stays in its file, unexported, where the
  // prefilter keeps it for naming Shown or Fill. Out of reach of a syntax check: `as any`, and `as typeof x` of a Shown x.
  const shownTypes = new Set([`${KNOWN_LINE_MODULE}#Shown`, `${KNOWN_LINE_MODULE}#Fill`])
  type OwnType = ts.TypeAliasDeclaration | ts.InterfaceDeclaration
  /** What the reference [ref] types, climbing through types, type members and a function type's parameters: `'typed'`
   *  for a parameter, a variable, a property or a return, the type alias or interface it is part of, else null. */
  const typedBy = (ref: ts.Node): 'typed' | OwnType | null => {
    let node = ref
    for (let up = ref.parent; up; node = up, up = up.parent) {
      if (ts.isTypeNode(up) || ts.isTypeElement(up)) continue
      if (ts.isParameter(up) && up.type === node) {
        if (ts.isTypeNode(up.parent) || ts.isTypeElement(up.parent)) continue
        return 'typed'
      }
      if ((ts.isVariableDeclaration(up) || ts.isPropertyDeclaration(up) || ts.isFunctionLike(up)) && up.type === node) return 'typed'
      if (ts.isHeritageClause(up) && ts.isInterfaceDeclaration(up.parent)) continue
      if ((ts.isTypeAliasDeclaration(up) && up.type === node) || ts.isInterfaceDeclaration(up)) return up
      return null
    }
    return null
  }
  /** [type]'s name when it is at its module's top and not exported, so every use of it is in its own file. */
  const ownType = (file: Parsed, type: OwnType): string | null => ts.isSourceFile(type.parent)
    && !ts.getModifiers(type)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ? `${file.path}#${type.name.text}` : null
  const shownReferences = (): typeof typeReferences => typeReferences.filter(({ file, name }) => {
    const origin = originOf(file, name)
    return !!origin && shownTypes.has(keyOf(origin))
  })
  // The types made of them, to a fixed point: a type made of one made of Shown is one too.
  for (let grew = true; grew;) {
    grew = false
    for (const { file, node } of shownReferences()) {
      const by = file.path === KNOWN_LINE_MODULE ? null : typedBy(node)
      const own = by && by !== 'typed' ? ownType(file, by) : null
      if (own && !shownTypes.has(own)) {
        shownTypes.add(own)
        grew = true
      }
    }
  }
  const inShownPart = (node: ts.Node): boolean => {
    for (let up = node.parent; up; up = up.parent) if (ts.isFunctionDeclaration(up) && up.name?.text === 'shownPart') return true
    return false
  }
  for (const { file, node } of shownReferences()) {
    if (file.path === KNOWN_LINE_MODULE) {
      // There Shown and Fill are declared, made of each other and exported: only its casts are read.
      let up = node.parent
      while (ts.isTypeNode(up)) up = up.parent
      if ((ts.isAsExpression(up) || ts.isTypeAssertionExpression(up) || ts.isSatisfiesExpression(up)) && !inShownPart(up))
        findings.push({ at: lineAt(file, node), rule: 'shown-type' })
      continue
    }
    const by = typedBy(node)
    if (by !== 'typed' && !(by && ownType(file, by))) findings.push({ at: lineAt(file, node), rule: 'shown-type' })
  }
  // Nor is a type made of them exported by name later.
  for (const file of files.values()) {
    for (const statement of file.file.statements) {
      const names = ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)
        ? statement.exportClause.elements.map((element) => element.propertyName ?? element.name)
        : ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression) ? [statement.expression] : []
      for (const name of names)
        if (ts.isIdentifier(name) && shownTypes.has(`${file.path}#${name.text}`)) findings.push({ at: lineAt(file, name), rule: 'shown-type' })
    }
  }
  return { findings, knownLineClasses: knownLineClasses.sort(), constructions, tables: tableSites.size, tableArguments }
}

/**
 * What the ratchet says of each class in [recorded], in its order: more constructions than recorded fail with their
 * sites, fewer ask for the lower count, so the count never loosens silently.
 */
function ratchet(constructions: Record<string, string[]>, recorded: Readonly<Record<string, number>>): string[] {
  return Object.entries(recorded).flatMap(([name, count]) => {
    const sites = constructions[name] ?? []
    if (sites.length > count) return [`${name}: found ${sites.length}, recorded ${count}. Make the new line a known line (lib/knownLine.ts): ${sites.join(', ')}`]
    return sites.length < count ? [`${name}: found ${sites.length}, recorded ${count}; lower it to ${sites.length}`] : []
  })
}

/** Every source file under cli/src but specs, tests, `testing/` and the core's files. */
function realTree(): Source[] {
  const core = new Set(readPathList(join(SRC, CORE_FILES)))
  const sources: Source[] = []
  const visit = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name)
      const path = relative(SRC, full).split(sep).join('/')
      if (entry.isDirectory()) {
        if (path !== 'testing') visit(full)
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') && !entry.name.endsWith('.test.ts') && !core.has(path)) {
        sources.push({ path, text: readFileSync(full, 'utf8') })
      }
    }
  }
  visit(SRC)
  return sources
}

/**
 * PortFailure's shape in [text] (lib/sharedMachinesPort.ts, read only: a core file): exactly
 * `{ failed: { status: number; code: string } }`, so no words ride along with a refusal (#5391 took its message away).
 * One finding at the interface's line when it differs, at line 1 when there is none.
 */
function portFailureShape(path: string, text: string): Finding[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const port = file.statements.find((statement): statement is ts.InterfaceDeclaration =>
    ts.isInterfaceDeclaration(statement) && statement.name.text === 'PortFailure')
  /** [members] are exactly [want]: each a plain property, by name, of the type [want] says. */
  const exactly = (members: ts.NodeArray<ts.TypeElement>, want: Record<string, (type: ts.TypeNode) => boolean>): boolean =>
    members.length === Object.keys(want).length && members.every((member) => ts.isPropertySignature(member)
      && !member.questionToken && ts.isIdentifier(member.name) && Object.hasOwn(want, member.name.text)
      && !!member.type && want[member.name.text]?.(member.type) === true)
  const keyword = (kind: ts.SyntaxKind) => (type: ts.TypeNode): boolean => type.kind === kind
  const ok = !!port && !port.heritageClauses && !port.typeParameters && exactly(port.members, {
    failed: (type) => ts.isTypeLiteralNode(type)
      && exactly(type.members, { status: keyword(ts.SyntaxKind.NumberKeyword), code: keyword(ts.SyntaxKind.StringKeyword) }),
  })
  if (ok) return []
  const line = port ? file.getLineAndCharacterOfPosition(port.getStart(file)).line + 1 : 1
  return [{ at: `${path}:${line}`, rule: 'port-failure' }]
}

/** The modules whose importers are in the messages area, besides every file under messages/ (#5378). */
const MESSAGE_MODULES = new Set(['messages/model.ts', 'messages/rpc.ts', 'messages/messageLines.ts'])

/**
 * The log rule over [sources] (#5378): a messages line's parts (a harness's name, the person's path) are for the
 * person's screen, never a log line, which keeps the code. In the messages area (a file under messages/, or one
 * importing messages/model.ts, rpc.ts or messageLines.ts), a log call (`console.<any>(…)`, `log(…)`, `<x>.log(…)`)
 * holds none of: a `.message` or `.detail` that ends its chain (`entry.message.id` reads a field of it); a `.fill`; a
 * call of `lineOf` or `shownLine`; the enclosing catch clause's own error as a value, but to read a field of it or as
 * the argument of `errorKind` or `codeOrLength`. Area-wide, not tree-wide: 30 CLI screen lines print a `.message` to the
 * person's own terminal. Out of reach of a syntax check: words put in a variable first, then logged.
 */
function loggedLines(sources: readonly Source[]): Finding[] {
  const findings: Finding[] = []
  for (const source of sources) {
    const inArea = source.path.startsWith('messages/')
    // The text first, as parsing every file is slow: an import of one of the modules names its path.
    if (!inArea && !/messages\/(?:model|rpc|messageLines)\.js/.test(source.text)) continue
    const parsed = parse(source)
    if (!inArea && !parsed.file.statements.some((statement) => ts.isImportDeclaration(statement)
      && ts.isStringLiteral(statement.moduleSpecifier) && MESSAGE_MODULES.has(moduleOf(source.path, statement.moduleSpecifier.text)))) continue
    /** The name [callee] calls: an import's own name, so `import { lineOf as L }` is lineOf. */
    const called = (callee: ts.Expression): string => {
      const inner = bare(callee)
      if (ts.isPropertyAccessExpression(inner)) return inner.name.text
      if (!ts.isIdentifier(inner)) return ''
      const imported = parsed.imports.get(inner.text)
      return imported && !('namespace' in imported) ? imported.name : inner.text
    }
    const isLog = (callee: ts.Expression): boolean => {
      const inner = bare(callee)
      return ts.isIdentifier(inner) ? inner.text === 'log' : ts.isPropertyAccessExpression(inner)
        && (inner.name.text === 'log' || (ts.isIdentifier(inner.expression) && inner.expression.text === 'console'))
    }
    /** The property [node] reads by name, `x.name` or `x['name']`. */
    const reads = (node: ts.Node): string | undefined => ts.isPropertyAccessExpression(node) ? node.name.text
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined
    /** [node] with the parentheses, casts and `!` around it. */
    const outer = (node: ts.Node): ts.Node => {
      let top = node
      while (ts.isParenthesizedExpression(top.parent) || ts.isAsExpression(top.parent) || ts.isTypeAssertionExpression(top.parent)
        || ts.isNonNullExpression(top.parent) || ts.isSatisfiesExpression(top.parent)) top = top.parent
      return top
    }
    /** Whether [node]'s value is read only for a field of it, `x.message.id`, not called on (`x.message.slice()`). */
    const fieldRead = (node: ts.Node): boolean => {
      const top = outer(node)
      const parent = top.parent
      return ts.isPropertyAccessExpression(parent) && parent.expression === top
        && !(ts.isCallExpression(parent.parent) && parent.parent.expression === parent)
    }
    /** Whether the caught error [id] is used but for a field, or as errorKind's or codeOrLength's argument. */
    const errorItself = (id: ts.Identifier): boolean => {
      const top = outer(id)
      const parent = top.parent
      if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === top) return false
      return !(ts.isCallExpression(parent) && parent.expression !== top && ['errorKind', 'codeOrLength'].includes(called(parent.expression)))
    }
    const leaks = (node: ts.Node, caught: ReadonlySet<string>): boolean => {
      const read = reads(node)
      if (read === 'fill' || ((read === 'message' || read === 'detail') && !fieldRead(node))) return true
      if (ts.isCallExpression(node) && ['lineOf', 'shownLine'].includes(called(node.expression))) return true
      if (ts.isIdentifier(node) && caught.has(node.text) && !isName(node) && errorItself(node)) return true
      return ts.forEachChild(node, (child) => leaks(child, caught) || undefined) === true
    }
    /** The names the catch clauses around [node] bind. */
    const caughtAt = (node: ts.Node): Set<string> => {
      const names = new Set<string>()
      const bind = (name: ts.BindingName): void => {
        if (ts.isIdentifier(name)) names.add(name.text)
        else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bind(element.name)
      }
      for (let up = node.parent; up; up = up.parent) if (ts.isCatchClause(up) && up.variableDeclaration) bind(up.variableDeclaration.name)
      return names
    }
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && isLog(node.expression)) {
        const caught = caughtAt(node)
        if (node.arguments.some((argument) => leaks(argument, caught))) findings.push({ at: lineAt(parsed, node), rule: 'logged-line' })
      }
      ts.forEachChild(node, visit)
    }
    visit(parsed.file)
  }
  return findings
}

/** The names in [classes] whose prototype does not reach KnownLine. */
function outsideKnownLine(classes: Readonly<Record<string, { prototype: unknown }>>): string[] {
  return Object.entries(classes).filter(([, known]) => known !== KnownLine && !(known.prototype instanceof KnownLine)).map(([name]) => name)
}

/**
 * The [sources] the walk must see, by their text alone: parsing the whole of cli/src was most of the real tree's time.
 * Sound, as each file the walk finds something in, and each file a chain it follows passes through, names one of:
 * - a word: `KnownLine` (`KnownLines` too), `lineOf`, `Shown`, `Fill`, a class of [names] (FOLDED's and NOT_FOLDED's,
 *   which list every known-line class and every subclass of a class not folded yet: an unlisted one, found in a file
 *   naming its base, fails), or a name a kept file gives one in an import or export clause (`import { MessageError as
 *   ME }`, then `export { ME as Oops }`, then `import { Oops }`). A type made of Shown or Fill is used only in its own
 *   file, which names them (the walk's pass 5), so its name is no word;
 * - `export *`;
 * - as a relative target (`'./model.js'`, resolved as the walk resolves it) of anything but an import of named bindings
 *   alone, none of them `default`, which reaches a guarded name only by naming it: a namespace, a default import, an
 *   import() or an `export … from`. Its module holds a guarded name or exports a default: each of [guardedModules]
 *   (NOT_FOLDED's) and lib/knownLine.ts, each kept file that names one of these by any target and exports (`export *`,
 *   `export {…} from`, an import exported again), and each kept file that exports a default (`import F from
 *   './model.js'`, `import { default as F }`). A namespace or an import() names no word (`export const load = () =>
 *   import('./model.js')`), so only its module keeps its file.
 * The words and modules grow with the files kept, to a fixed point.
 */
function prefilter(sources: readonly Source[], names: readonly string[], guardedModules: readonly string[]): Source[] {
  const words = new Set(['KnownLine', 'KnownLines', 'lineOf', 'Shown', 'Fill', ...names])
  const modules = new Set([KNOWN_LINE_MODULE, ...guardedModules])
  // Each file's relative targets, once, each marked when an import of named bindings alone takes it. By path, as a
  // module's file name alone matches 7 store.ts and 3 model.ts; and the named imports of the modules are most of their
  // importers (the real tree keeps 112 files with them, 51 without).
  const targets = new Map(sources.map(({ path, text }) => [path, [...text.matchAll(/(\bimport\s+(?:type\s+)?\{(?:(?!\bdefault\b)[^}])*\}\s*from\s*)?['"`](\.\.?\/[^'"`\n]*\.js)['"`]/g)]
    .map(([, named, specifier]) => ({ module: moduleOf(path, specifier ?? ''), named: !!named }))]))
  const namesModule = (path: string, any: boolean): boolean => targets.get(path)?.some(({ module, named }) => (any || !named) && modules.has(module)) === true
  // A pass that keeps no new file can still grow the words or modules (a file names one that a file after it makes),
  // so the fixed point is of the words and modules, not of the files kept.
  for (;;) {
    const grown = words.size + modules.size
    const pattern = new RegExp(['KnownLine', String.raw`export\s*\*`, String.raw`\b(?:${[...words].join('|')})\b`].join('|'))
    const kept = sources.filter(({ path, text }) => pattern.test(text) || namesModule(path, false))
    for (const { path, text } of kept) {
      for (const [, clause] of text.matchAll(/\b(?:import|export)\b[^;{}]*\{([^}]*)\}/g))
        for (const [, from, to] of (clause ?? '').matchAll(/\b(\w+)\s+as\s+(\w+)/g)) if (from && to && words.has(from)) words.add(to)
      if (/\bexport\s+default\b|\bdefault\s*(?:\bas\b|[,}])/.test(text) || (/\bexport\s*(?:type\s*)?[*{]/.test(text) && namesModule(path, true)))
        modules.add(path)
    }
    if (words.size + modules.size === grown) return kept
  }
}

let walked: Walked | undefined
/** The real tree's walk, made once for every case that reads it. */
function realWalk(): Walked {
  walked ??= walk(prefilter(realTree(), [...Object.keys(FOLDED), ...Object.keys(NOT_FOLDED)], Object.values(NOT_FOLDED).map(({ module }) => module)),
    Object.entries(NOT_FOLDED).map(([name, { module }]) => `${module}#${name}`))
  return walked
}

describe('the known-line check (#5378)', () => {
  it('a KnownLines table holds only words written here: a ${…}, an identifier, a call, a computed key, a shorthand and a spread of a non-table each fail (#5378)', () => {
    const table = (body: string): Source => ({ path: 'area/lines.ts', text:
      `import type { KnownLines } from '../lib/knownLine.js'\nimport { OTHER, make } from './other.js'\nconst x = 'w'\n` +
      `export const LINES: KnownLines<'a'> = {\n  ${body}\n}` })
    for (const body of ['a: `said ${x}`', 'a: x', 'a: make()', '[x]: \'A.\'', 'a', '...OTHER, a: \'A.\'', '...make(), a: \'A.\''])
      expect(walk([table(body)], []).findings, body).toEqual([{ at: 'area/lines.ts:4', rule: 'table' }])
    // A cast or a satisfies is a table site too, wherever it is.
    expect(walk([{ path: 'b.ts', text: "import type { KnownLines } from './lib/knownLine.js'\nconst y = 'w'\nexport const B = { a: y } satisfies KnownLines<'a'>" }], []).findings)
      .toEqual([{ at: 'b.ts:3', rule: 'table' }])
  })

  it('a table may spread another table by name; a KnownLines parameter, a kind cast and another module\'s KnownLines are not tables (#5378)', () => {
    // The real messages/sharedTabLines.ts and messages/sharedTabs.ts:165 shapes, the accountLine.ts:64 cast, and a
    // KnownLines type that is not lib/knownLine.ts's.
    const sources: Source[] = [
      { path: 'messages/lines.ts', text: "import type { KnownLines } from '../lib/knownLine.js'\nexport const T: KnownLines<'a' | 'b'> = { a: 'A.', b: `B {status}.` }\nexport const U: KnownLines<'a' | 'b'> = { ...T, a: 'A2.' }" },
      { path: 'messages/use.ts', text: "import { lineOf, type KnownLines } from '../lib/knownLine.js'\nimport { T } from './lines.js'\nconst dataOf = (code: string, lines: KnownLines<'a' | 'b'> = T) => lineOf(lines, code as 'a')" },
      { path: 'other/own.ts', text: "type KnownLines<K extends string> = Record<K, string>\nconst x = 'w'\nexport const V: KnownLines<'a'> = { a: x }" },
    ]
    expect(walk(sources, []).findings).toEqual([])
  })

  it('the real tree passes the walk, which finds its tables and their arguments, and the log rule (#5378)', () => {
    const { findings, tables, tableArguments } = realWalk()
    expect(findings.map(({ at, rule }) => `${at}: ${WHY[rule]}`)).toEqual([])
    // So a change to how it reads (a renamed lineOf, a moved knownLine.ts) cannot quietly find nothing.
    expect(tables, 'the KnownLines tables the walk found').toBeGreaterThanOrEqual(11)
    expect(tableArguments, 'the lineOf calls and KnownLine supers the walk checked').toBeGreaterThanOrEqual(14)
    expect(loggedLines(realTree()).map(({ at, rule }) => `${at}: ${WHY[rule]}`)).toEqual([])
  })

  it('the text prefilter keeps every file a chain to a listed name passes through (#5378)', () => {
    const sources: Source[] = [
      { path: 'messages/model.ts', text: 'export class MessageError extends Error {}\nexport default MessageError' },
      { path: 'messages/rpc.ts', text: "import { MessageError as ME } from './model.js'\nexport { ME }\nexport { ME as Oops }" },
      { path: 'messages/a.ts', text: "import { ME } from './rpc.js'\nthrow new ME('A', 'one')" },
      { path: 'messages/b.ts', text: "import { Oops } from './rpc.js'\nthrow new Oops('A', 'two')" },
      { path: 'messages/c.ts', text: "import Model from './model.js'\nthrow new Model('A', 'three')" },
      { path: 'messages/d.ts', text: "export { Oops as Twice } from './rpc.js'" },
      { path: 'messages/e.ts', text: "import { Twice } from './d.js'\nthrow new Twice('A', 'four')" },
      { path: 'messages/f.ts', text: "import { default as Base } from './model.js'\nthrow new Base('A', 'five')" },
      { path: 'area/lines.ts', text: "import type { KnownLines } from '../lib/knownLine.js'\nexport const T: KnownLines<'a'> = { a: 'A.' }" },
      { path: 'area/star.ts', text: "export * from './lines.js'" },
      { path: 'other/plain.ts', text: "import { join } from 'node:path'\nexport const at = join('a', 'b')\nswitch (at) { default: break }" },
    ]
    expect(prefilter(sources, ['MessageError'], ['messages/model.ts']).map(({ path }) => path)).toEqual(sources.slice(0, -1).map(({ path }) => path))
  })

  it('the text prefilter grows its words and modules to a fixed point, whatever the order of the files (#5378)', () => {
    // A names B's X before B makes X a word: the pass that keeps no new file still grows the words, by Y.
    const sources: Source[] = [
      { path: 'messages/model.ts', text: 'export class MessageError extends Error {}' },
      { path: 'messages/a.ts', text: "export * from './z.js'\nexport { X as Y } from './b.js'" },
      { path: 'messages/b.ts', text: "export { MessageError as X } from './model.js'" },
      { path: 'messages/c.ts', text: "import { Y } from './a.js'\nthrow new Y('A', 'one')" },
    ]
    expect(prefilter(sources, ['MessageError'], ['messages/model.ts']).map(({ path }) => path)).toEqual(sources.map(({ path }) => path))
    expect(walk(prefilter(sources, ['MessageError'], ['messages/model.ts']), ['messages/model.ts#MessageError']).constructions).toEqual({ MessageError: ['messages/c.ts:2'] })
  })

  it('the text prefilter keeps a file that names Shown or Fill, under another name too (#5378)', () => {
    const sources: Source[] = [
      { path: 'messages/rpc.ts', text: "import { codeOf, type Fill } from '../lib/knownLine.js'\ntype LineOptions = Fill & { code?: string }\nexport const o = {} as LineOptions" },
      { path: 'area/again.ts', text: "export { type Shown as Part } from '../lib/knownLine.js'" },
      { path: 'area/use.ts', text: "import type { Part } from './again.js'\nexport const p = 'x' as Part" },
    ]
    expect(walk(prefilter(sources, [], []), []).findings).toEqual([
      { at: 'messages/rpc.ts:3', rule: 'shown-type' }, { at: 'area/use.ts:2', rule: 'shown-type' }])
  })

  it('the text prefilter keeps a table typed through an alias of KnownLines (#5378)', () => {
    const typed: Source[] = [
      { path: 'area/words.ts', text: "export { type KnownLines as Words } from '../lib/knownLine.js'" },
      { path: 'area/lines.ts', text: "import type { Words } from './words.js'\nconst x = 'w'\nexport const T: Words<'a'> = { a: x }" },
    ]
    expect(walk(prefilter(typed, [], []), []).findings).toEqual([{ at: 'area/lines.ts:3', rule: 'table' }])
  })

  it('the text prefilter keeps a file that names no guarded word but takes a namespace or an import() of a module that holds one (#5378)', () => {
    const sources: Source[] = [
      { path: 'messages/model.ts', text: 'export class MessageError extends Error {}' },
      // A namespace only, an import() only, and a namespace exported again.
      { path: 'messages/deps.ts', text: "import * as model from './model.js'\nexport const deps = { model }" },
      { path: 'messages/hide.ts', text: "export const load = () => import('./model.js')" },
      { path: 'messages/use.ts', text: "import { load } from './hide.js'\nexport const f = async (text: string) => { const { MessageError: E } = await load(); throw new E(text) }" },
      { path: 'messages/share.ts', text: "import * as model from './model.js'\nexport { model }" },
      // A module that holds one by `export {…} from`, by an import exported again, or by `export *` of such a module.
      { path: 'messages/again.ts', text: "export { MessageError as Oops } from './model.js'" },
      { path: 'messages/far.ts', text: "import * as again from './again.js'\nexport const m = again" },
      { path: 'messages/local.ts', text: "import { MessageError } from './model.js'\nexport { MessageError }" },
      { path: 'messages/near.ts', text: "import * as local from './local.js'\nexport const n = local" },
      { path: 'messages/all.ts', text: "export * from './again.js'" },
      { path: 'messages/wide.ts', text: "export const w = () => import('./all.js')" },
      // Dropped: a namespace of a module that holds none, or of a module of the same file name elsewhere, and a named
      // import of another name of a module that holds one.
      { path: 'other/plain.ts', text: "import * as path from 'node:path'\nexport const p = path" },
      { path: 'other/same.ts', text: "import * as model from './model.js'\nexport const q = model" },
      { path: 'messages/named.ts', text: "import { other } from './model.js'\nexport const o = other" },
    ]
    expect(prefilter(sources, ['MessageError'], ['messages/model.ts']).map(({ path }) => path)).toEqual(sources.slice(0, -3).map(({ path }) => path))
    expect(walk(prefilter(sources, ['MessageError'], ['messages/model.ts']), ['messages/model.ts#MessageError']).findings).toEqual(
      ['deps.ts:2', 'hide.ts:1', 'share.ts:2', 'far.ts:2', 'near.ts:2', 'wide.ts:1'].map((at) => ({ at: `messages/${at}`, rule: 'value-reference' })))
  })
})

describe('PortFailure in the known-line check (#5378)', () => {
  it('PortFailure carries a status and a code, nothing else (#5378)', () => {
    const port = (body: string): Finding[] => portFailureShape('lib/sharedMachinesPort.ts', `\n${body}`)
    expect(port('export interface PortFailure { failed: { status: number; code: string } }')).toEqual([])
    // 4ff5b4a4c6's, before #5391 took its message away.
    for (const body of ['export interface PortFailure { failed: { status: number; code: string; message: string } }',
      'export interface PortFailure { failed: { status: number; code: string }; detail: string }',
      'export interface PortFailure { failed: { status: number; code: unknown } }', 'export type Other = 1'])
      expect(port(body), body).toEqual([{ at: `lib/sharedMachinesPort.ts:${body.startsWith('export interface') ? 2 : 1}`, rule: 'port-failure' }])
    expect(portFailureShape('lib/sharedMachinesPort.ts', readFileSync(join(SRC, 'lib', 'sharedMachinesPort.ts'), 'utf8'))).toEqual([])
  })

  it.each([...Object.keys(KIND_OF_CODE), 'SOMETHING_NEW', 'OUTSIDE-WORDS-5378 <b>said</b>'])(
    'a shared-machine refusal is told in a SHARED_MACHINE_LINES line, its status filled: %s (#5378)', (code) => {
      for (const status of [400, 404, 409, 502, 504]) {
        const failure: PortFailure = { failed: { status, code } }
        const { message } = answerFailure(failure, () => {})
        expect(Object.values(SHARED_MACHINE_LINES).map((line) => line.replace('{status}', String(status))), `${status} ${code}`).toContain(message)
      }
    })
})

describe('the known-line check: constructions and known-line classes (#5378)', () => {
  const LINES: Source = { path: 'area/lines.ts', text: "import type { KnownLines } from '../lib/knownLine.js'\n"
    + "export const T: KnownLines<'a'> = { a: 'A.' }\nexport const S = { a: 'S.' } satisfies KnownLines<'a'>" }
  const KNOWN = "import { KnownLine, lineOf, type KnownLines } from '../lib/knownLine.js'\nimport { T, S, T as U } from './lines.js'\n"
  /** The findings for one line of area/x.ts, which imports lib/knownLine.ts and area/lines.ts's two tables. */
  const at = (line: string): Finding[] => walk([LINES, { path: 'area/x.ts', text: KNOWN + line }], []).findings

  it.each([
    ['an object literal', "lineOf({ a: 'A.' }, 'a')"],
    ['an object literal in parentheses and cast', "lineOf(({ a: 'A.' }) as KnownLines<'a'>, 'a')"],
    ['a spread object', "lineOf({ ...T }, 'a')"],
    ['a plain Record by name', "const R: Record<'a', string> = { a: 'A.' }; lineOf(R, 'a')"],
    ['a property access', "lineOf(AREA.lines, 'a')"],
    ['a call', "lineOf(linesFor('a'), 'a')"],
    ['a parameter that is not KnownLines', "function f(lines: Record<'a', string>) { return lineOf(lines, 'a') }"],
    ['an outer function\'s KnownLines parameter', "function f(lines: KnownLines<'a'>) { return () => lineOf(lines, 'a') }"],
    ['a local name over an imported table', "function f() { const T = { a: 'A.' }; return lineOf(T, 'a') }"],
    ['a subclass\'s super with a call', "export class AreaLine extends KnownLine<'a'> { constructor() { super(linesFor(), 'a') } }"],
    ['a subclass\'s super with its constructor\'s KnownLines parameter', "export class Relay extends KnownLine<'a'> { constructor(l: KnownLines<'a'>) { super(l, 'a') } }"],
    ['a satisfies-typed table', "lineOf(S, 'a')"],
    ['a cast-typed table', "const C = { a: 'C.' } as KnownLines<'a'>; lineOf(C, 'a')"],
    ['a var hoisted from an inner block over an imported table', "function f() { { var T = { a: 'A.' } } return lineOf(T, 'a') }"],
    ['a var over the KnownLines parameter', "function f(lines: KnownLines<'a'>) { if (lines) { var lines = { a: 'x' } } return lineOf(lines, 'a') }"],
  ])('a table argument that is not a table by name or the function\'s own KnownLines parameter fails: %s (#5378)', (_shape, line) => {
    expect(at(line)).toEqual([{ at: 'area/x.ts:3', rule: 'table-argument' }])
  })

  it('a table name is a const declared at a module\'s top, typed KnownLines (#5378)', () => {
    const let_: Source = { path: 'area/let.ts', text: "import { lineOf, type KnownLines } from '../lib/knownLine.js'\nexport let T: KnownLines<'a'> = { a: 'A.' }\nlineOf(T, 'a')" }
    expect(walk([let_], []).findings).toEqual([{ at: 'area/let.ts:3', rule: 'table-argument' }])
    // A table spread under a local name of the same name is not the table.
    expect(at("function f(x: string) { const T = { a: x }; const L: KnownLines<'a'> = { ...T }; return L }")).toEqual([{ at: 'area/x.ts:3', rule: 'table' }])
    // A table reached through a namespace, as an argument and as a spread.
    const ns: Source = { path: 'area/ns.ts', text: "import { lineOf, type KnownLines } from '../lib/knownLine.js'\nimport * as L from './lines.js'\n"
      + "export const M: KnownLines<'a'> = { ...L.T }\nlineOf(L.T, 'a')\nlineOf(M, 'a')" }
    expect(walk([LINES, ns], []).findings).toEqual([])
    // A parameter that shadows the namespace is not it.
    const shadow: Source = { path: 'area/shadow.ts', text: "import { lineOf, type KnownLines } from '../lib/knownLine.js'\nimport * as L from './lines.js'\n"
      + "export function f(L: { T: KnownLines<'a'> }) { return lineOf(L.T, 'a') }" }
    expect(walk([LINES, shadow], []).findings).toEqual([{ at: 'area/shadow.ts:3', rule: 'table-argument' }])
  })

  it.each([
    ['assigned', "function f(lines: KnownLines<'a'>) { lines = { a: x }; return lineOf(lines, 'a') }"],
    ['assigned in parentheses', "function f(lines: KnownLines<'a'>) { (lines) = { a: x }; return lineOf(lines, 'a') }"],
    ['given a default by ??=', "function f(lines: KnownLines<'a'>) { lines ??= { a: x }; return lineOf(lines, 'a') }"],
    ['a table of the same file assigned by ||=', "const L: KnownLines<'a'> = { a: 'L.' }; L ||= { a: x }"],
    ['assigned through an array pattern', "function f(lines: KnownLines<'a'>) { [lines] = [{ a: x }]; return lineOf(lines, 'a') }"],
    ['assigned through an array pattern\'s default, once', "function f(lines: KnownLines<'a'>) { [lines = { a: x }] = []; return lineOf(lines, 'a') }"],
    ['assigned through an object pattern', "function f(lines: KnownLines<'a'>) { ({ lines } = { lines: { a: x } }); return lineOf(lines, 'a') }"],
    ['assigned through a renamed object pattern', "function f(lines: KnownLines<'a'>) { ({ k: lines } = { k: { a: x } }); return lineOf(lines, 'a') }"],
    ['assigned through an object rest', "function f(lines: KnownLines<'a'>) { ({ ...lines } = { a: x }); return lineOf(lines, 'a') }"],
    ['assigned through a nested pattern', "function f(lines: KnownLines<'a'>) { [{ k: [lines] }] = [{ k: [{ a: x }] }]; return lineOf(lines, 'a') }"],
    ['a for…of target', "function f(lines: KnownLines<'a'>) { for (lines of [{ a: x }]) break; return lineOf(lines, 'a') }"],
    ['a for…in target', "function f(lines: KnownLines<'a'>) { for (lines in { a: x }) break; return lineOf(lines, 'a') }"],
    ['a for…of pattern target', "function f(lines: KnownLines<'a'>) { for ([lines] of [[{ a: x }]]) break; return lineOf(lines, 'a') }"],
  ])('a table or a KnownLines parameter is never assigned: %s (#5378)', (_shape, line) => {
    expect(at(line)).toEqual([{ at: 'area/x.ts:3', rule: 'table-assigned' }])
  })

  it('a KnownLines parameter\'s default is a table by name or words written here; a KnownLines declaration with no table fails on its own (#5378)', () => {
    expect(at("const f = (lines: KnownLines<'a'> = { a: `${process.env.X}` }) => lineOf(lines, 'a')")).toEqual([{ at: 'area/x.ts:3', rule: 'table' }])
    expect(at("const f = (lines: KnownLines<'a'> = AREA.lines) => lineOf(lines, 'a')")).toEqual([{ at: 'area/x.ts:3', rule: 'table' }])
    expect(at("const f = (lines: KnownLines<'a'> = { a: 'A.' }) => lineOf(lines, 'a')")).toEqual([])
    expect(at("class A { lines: KnownLines<'a'> }")).toEqual([{ at: 'area/x.ts:3', rule: 'table-uninitialized' }])
    expect(at("let L: KnownLines<'a'>")).toEqual([{ at: 'area/x.ts:3', rule: 'table-uninitialized' }])
  })

  it('a table and lineOf are found by where they are declared, not by their names (#5378)', () => {
    // A Record that shares a table's name, in another file.
    const y: Source = { path: 'other/y.ts', text: "import { lineOf } from '../lib/knownLine.js'\nconst T: Record<'a', string> = { a: 'A.' }\nlineOf(T, 'a')" }
    expect(walk([LINES, y], []).findings).toEqual([{ at: 'other/y.ts:3', rule: 'table-argument' }])
    // A Record cast to KnownLines: the cast is a table site holding a name (Task 1), and no table argument.
    expect(at("const R: Record<'a', string> = { a: 'A.' }; lineOf(R as KnownLines<'a'>, 'a')").map(({ rule }) => rule).sort())
      .toEqual(['table', 'table-argument'])
    // cable/hosts/hcClient.ts's own lineOf, given an object.
    expect(walk([{ path: 'cable/hc.ts', text: "const lineOf = (id: unknown, method: string, params: object) => ''\nlineOf(1, 'hello', { generation: 1 })" }], []).findings).toEqual([])
  })

  it.each([
    ['an imported table', "lineOf(T, 'a')"],
    ['an imported table under another name', "lineOf(U, 'a')"],
    ['a table of the same file', "const L: KnownLines<'a'> = { a: 'L.' }; lineOf(L, 'a')"],
    ['the function\'s own KnownLines parameter', "function f(lines: KnownLines<'a'>) { return lineOf(lines, 'a') }"],
    ['a defaulted KnownLines parameter (messages/sharedTabs.ts:165)', "const f = (lines: KnownLines<'a'> = T) => lineOf(lines, 'a')"],
    ['a constructor\'s KnownLines parameter (lib/knownLine.ts:21)', "class Own extends Error { constructor(lines: KnownLines<'a'>) { super(lineOf(lines, 'a')) } }"],
    ['a subclass\'s super with a table', "export class AreaLine extends KnownLine<'a'> { constructor() { super(T, 'a') } }"],
  ])('a table argument passes: %s (#5378)', (_shape, line) => {
    expect(at(line)).toEqual([])
  })

  it('a direct new KnownLine fails: a line is always an area\'s (#5378)', () => {
    expect(at("throw new KnownLine(T, 'a')")).toEqual([{ at: 'area/x.ts:3', rule: 'direct-known-line' }])
    expect(at("throw new KnownLine(AREA.lines, 'a')")).toContainEqual({ at: 'area/x.ts:3', rule: 'table-argument' })
    // In parentheses it is the same new, and lineOf the same call.
    expect(at("throw new (KnownLine)(T, 'a')")).toEqual([{ at: 'area/x.ts:3', rule: 'direct-known-line' }])
    expect(at("(lineOf)({ a: 'A.' }, 'a')")).toEqual([{ at: 'area/x.ts:3', rule: 'table-argument' }])
  })

  it.each([
    ['a cast callee', "throw new (KnownLine as any)(T, 'a')"],
    ['an alias', "const K = KnownLine; throw new K(T, 'a')"],
    ['an argument', "throw Reflect.construct(KnownLine, [T, 'a'])"],
    ['lineOf through call', "lineOf.call(null, { a: 'A.' }, 'a')"],
    ['lineOf as a value', "const pick = lineOf"],
    ['a shorthand property', "const kit = { lineOf }"],
  ])('KnownLine and lineOf are used only by name: %s fails (#5378)', (_shape, line) => {
    expect(at(line)).toEqual([{ at: 'area/x.ts:3', rule: 'value-reference' }])
  })

  it('KnownLine is used by name in a type, an instanceof, an import and an export (#5378)', () => {
    expect(at("let k: typeof KnownLine | KnownLine | null = null\nif (k instanceof KnownLine) k = null as unknown as KnownLine\nexport { KnownLine, lineOf }")).toEqual([])
    expect(at("interface Shown extends KnownLine {}\nexport class Own implements KnownLine { kind = 'a'; name = 'n'; message = 'm' }")).toEqual([])
  })

  it('every known-line class reaches KnownLine, and the walk finds none that FOLDED does not list (#5378)', () => {
    expect(outsideKnownLine(FOLDED), 'a class FOLDED lists does not reach KnownLine').toEqual([])
    expect(outsideKnownLine({ KnownLine, DeviceLine, Plain: class Plain extends Error {} })).toEqual(['Plain'])
    expect(realWalk().knownLineClasses, 'a new known-line class: add it to FOLDED').toEqual(Object.keys(FOLDED).filter((name) => name !== 'KnownLine').sort())
    // A subclass of a subclass is found too; the deeper one needs no constructor, as its base's gives the table.
    const tab: Source = { path: 'cable/tab.ts', text: "import { DeviceLine } from './deviceLine.js'\nexport class TabLine extends DeviceLine {}" }
    const device: Source = { path: 'cable/deviceLine.ts', text: "import { KnownLine, type KnownLines } from '../lib/knownLine.js'\n"
      + "export const DEVICE_LINES: KnownLines<'a'> = { a: 'A.' }\nexport class DeviceLine extends KnownLine<'a'> { constructor(kind: 'a') { super(DEVICE_LINES, kind) } }" }
    expect(walk([device, tab], [])).toMatchObject({ findings: [], knownLineClasses: ['DeviceLine', 'TabLine'] })
    // With no constructor of its own, DeviceLine takes any caller's table: new DeviceLine({ a: words }, 'a').
    const bareLine: Source = { path: 'cable/deviceLine.ts', text: "import { KnownLine } from '../lib/knownLine.js'\nexport class DeviceLine extends KnownLine<'a'> {}" }
    expect(walk([bareLine, tab], [])).toMatchObject({ findings: [{ at: 'cable/deviceLine.ts:2', rule: 'known-line-constructor' }], knownLineClasses: ['DeviceLine', 'TabLine'] })
  })

  it.each([
    ['no constructor', "export class AreaLine extends KnownLine<'a'> {}"],
    ['a constructor with no body', "export declare class AreaLine extends KnownLine<'a'> { constructor(kind: 'a') }"],
  ])('a direct subclass of KnownLine has a constructor of its own, else any caller gives it a table: %s fails (#5378)', (_shape, line) => {
    expect(at(line)).toEqual([{ at: 'area/x.ts:3', rule: 'known-line-constructor' }])
  })

  it('only a direct subclass of KnownLine gives its super a table; a deeper subclass\'s super takes its base\'s arguments (#5378)', () => {
    const sources: Source[] = [
      { path: 'cable/deviceLine.ts', text: "import { KnownLine, type KnownLines } from '../lib/knownLine.js'\nexport const DEVICE_LINES: KnownLines<'a'> = { a: 'A.' }\n"
        + "export class DeviceLine extends KnownLine<'a'> { constructor(kind: 'a', status?: number) { super(DEVICE_LINES, kind, status) } }" },
      { path: 'cable/tab.ts', text: "import { DeviceLine } from './deviceLine.js'\nexport class TabLine extends DeviceLine { constructor() { super('stt_http', 500) } }" },
    ]
    expect(walk(sources, []).findings).toEqual([])
  })

  it.each([
    ['a class expression', "export const AreaLine = class extends KnownLine<'a'> { constructor() { super(T, 'a') } }"],
    ['a class inside a function', "export function f() { class Inner extends KnownLine<'a'> { constructor() { super(T, 'a') } } return Inner }"],
  ])('a known-line class is declared by name at a module\'s top, where FOLDED can list it: %s fails (#5378)', (_shape, line) => {
    const walked = walk([LINES, { path: 'area/x.ts', text: KNOWN + line }], [])
    expect(walked).toMatchObject({ findings: [{ at: 'area/x.ts:3', rule: 'known-line-class' }], knownLineClasses: [] })
  })
})

describe('the known-line check: Shown, and a line\'s parts never logged (#5378)', () => {
  it.each([
    ['a cast', "const s = 'x' as Shown"], ['an angle cast', "const s = <Shown>'x'"], ['a double cast', "const s = 'x' as unknown as Shown"],
    ['a cast to Fill', "const f = { name: 'x' } as Fill"], ['a cast inside a type', "const f = { name: 'x' } as Partial<Fill>"],
    ['a literal type naming it', "const f = { name: 'x' } as { name: Shown }"], ['a satisfies', 'const f = { count: 1 } satisfies Fill'],
    ['a type argument', "const s = id<Shown>('x')"], ['an instantiation expression', 'const make = id<Shown>'],
    ['an exported type alias', 'export type S = Shown'], ['an exported interface', 'export interface O extends Fill { code?: string }'],
    ['a type of this file exported later', 'type O = Fill & { code?: string }; export type { O }'],
    ['a cast to a type alias of this file', "type S = Shown; const s = 'x' as S"], ['a cast to an interface of this file', "interface O { name: Shown }; const o = { name: 'x' } as O"],
    ['a cast to a type made of a type of this file', 'type A = Fill; type B = A & { code?: string }; const b = {} as B'],
    ['a type alias inside a function', "function h() { type S = Shown; return 'x' }"],
    ['a type parameter', 'function g<T extends Fill>(t: T) { return t }'], ['a class\'s heritage', 'class C implements Fill { name = undefined }'],
    ['through a namespace', "const s = 'x' as kl.Shown"], ['under another name', "const s = 'x' as S2"],
  ])('Shown is never made outside shownPart: %s fails (#5378)', (_shape, line) => {
    const file = { path: 'area/x.ts', text: `import { type Shown, type Fill, type Shown as S2 } from '../lib/knownLine.js'\nimport * as kl from '../lib/knownLine.js'\n${line}` }
    expect(walk([file], []).findings).toEqual([{ at: 'area/x.ts:3', rule: 'shown-type' }])
  })

  it('Shown and Fill type a parameter, a variable, a property and a return, and a type of this file; knownLine.ts\'s shownPart casts (#5378)', () => {
    const text = "import { shownPart, type Shown, type Fill } from '../lib/knownLine.js'\n"
      + "export const f = (name: Shown, o: Fill & { code?: string }): Fill => ({ name, ...o })\nconst v: { fill: Fill } | null = null\n"
      + "export class C { fill: Fill = {} }\nexport const g = (cb: (s: Shown) => void) => cb(shownPart('x'))\n"
      // messages/rpc.ts's shape: a type of its own made of Fill, typing parameters and a variable.
      + 'type LineOptions = Fill & { code?: string }\nconst failed = (options: LineOptions = {}) => options\nlet ended: { options: LineOptions } | null = null'
    expect(walk([{ path: 'area/x.ts', text }], []).findings).toEqual([])
    const own = "declare const SHOWN: unique symbol\nexport type Shown = string & { readonly [SHOWN]: true }\nexport type Fill = { name?: Shown }\n"
      + 'export function shownPart(v: string): Shown { return v as Shown }'
    expect(walk([{ path: 'lib/knownLine.ts', text: own }], []).findings).toEqual([])
    // Only shownPart casts there.
    expect(walk([{ path: 'lib/knownLine.ts', text: `${own}\nexport const EMPTY = '' as Shown` }], []).findings).toEqual([{ at: 'lib/knownLine.ts:5', rule: 'shown-type' }])
    // Another module's own Shown is not this one.
    expect(walk([{ path: 'area/y.ts', text: "type Shown = string\nconst s = 'x' as Shown" }], []).findings).toEqual([])
  })

  it.each([
    ['a message', 'catch (error) { console.log((error as Error).message) }'], ['a message in a template', 'catch (e) { console.warn(`x ${(e as Error).message}`) }'],
    ['a message by its key', "deps.log(error['message'])"], ['a message cut', 'log(error.message.slice(0, 9))'],
    ['a detail', 'deps.log(answer.detail)'], ['a fill', 'log(`${error.fill.name}`)'], ['a line', "console.log(lineOf(MESSAGE_LINES, 'NOT_SHARED'))"],
    ['a shown line', "console.log(shownLine(error, 'x').line)"], ['the error', 'catch (error) { console.error(error) }'],
    ['the error in a template', 'catch (error) { console.log(`${error}`) }'], ['the error as a string', 'catch (error) { this.log(String(error)) }'],
    ['a destructured error', 'catch ({ message }) { console.log(message) }'],
  ])('a messages line never reaches a log: %s fails (#5378)', (_shape, line) => {
    const file = { path: 'messages/x.ts', text: `import { lineOf, shownLine } from '../lib/knownLine.js'\nimport { MESSAGE_LINES } from './messageLines.js'\nfunction f(deps: any, answer: any, error: any, log: any) { try {} ${line.startsWith('catch') ? line : `finally { ${line} }`} }` }
    expect(loggedLines([file])).toEqual([{ at: 'messages/x.ts:3', rule: 'logged-line' }])
  })

  it('a log of a code, a kind, a number or a field of the error passes; outside the area any log passes (#5378)', () => {
    const ok = "import { errorKind, codeOrLength } from '../lib/log.js'\nfunction f(answer: any, entry: any) {\n"
      + "  try {} catch (error) { console.log(`[x] ${answer.error} · ${errorKind(error)} · ${codeOrLength((error as any)?.code)} · ${String((error as any)?.code ?? 'E')}`) }\n"
      + "  console.log(fileLog({ kind: 'refused', code: answer.error }), entry.message.id, entry.message.length) }"
    expect(loggedLines([{ path: 'messages/x.ts', text: ok }])).toEqual([])
    expect(loggedLines([{ path: 'cli.ts', text: 'try {} catch (error) { console.error((error as Error).message) }' }])).toEqual([])
    expect(loggedLines([{ path: 'lib/y.ts', text: "import { MessageError } from '../messages/model.js'\ntry {} catch (e) { console.log(e) }" }]))
      .toEqual([{ at: 'lib/y.ts:2', rule: 'logged-line' }])
  })
})

describe('the known-line check: classes not folded yet (#5378)', () => {
  const MODEL: Source = { path: 'messages/model.ts', text: 'export class MessageError extends Error {}' }
  const ME = 'messages/model.ts#MessageError'

  it('a subclass of a class not folded yet must be listed, by where it is declared, with its count (#5378)', () => {
    const sources = [MODEL, { path: 'messages/foo.ts', text: "import { MessageError } from './model.js'\nexport class FooError extends MessageError {}" }]
    expect(walk(sources, [ME]).findings).toEqual([{ at: 'messages/foo.ts:2', rule: 'unlisted-subclass' }])
    expect(walk(sources, [ME, 'messages/foo.ts#FooError']).findings).toEqual([])
    // A FooError listed in another module is not this one.
    expect(walk(sources, [ME, 'messages/bar.ts#FooError']).findings).toEqual([{ at: 'messages/foo.ts:2', rule: 'unlisted-subclass' }])
    // A subclass inside a function is never listed: its constructions would dodge the count.
    const inner: Source = { path: 'messages/inner.ts', text: "import { MessageError } from './model.js'\nexport function f() {\n  class Inner extends MessageError {}\n  return new Inner('A', 'b')\n}" }
    expect(walk([MODEL, inner], [ME]).findings).toEqual([{ at: 'messages/inner.ts:3', rule: 'unlisted-subclass' }])
  })

  it('each not-yet-folded class is counted under its own name, through an alias, a namespace and a re-export; never a comment, a string, a type or instanceof (#5378)', () => {
    const sources: Source[] = [
      MODEL,
      { path: 'messages/rpc.ts', text: "import { MessageError } from './model.js'\nexport class RefusedError extends MessageError {}\nexport { MessageError as Oops } from './model.js'" },
      // lib/connectors/call.ts's shape: an import exported again.
      { path: 'messages/again.ts', text: "import { MessageError } from './model.js'\nexport { MessageError }" },
      { path: 'messages/a.ts', text: [
        "import { MessageError as ME } from './model.js'", "import * as model from './model.js'", "import { Oops, RefusedError } from './rpc.js'",
        "throw new ME('A', 'one')", "throw new model.MessageError('A', 'two')", "throw new Oops('A', 'three')", "throw new RefusedError('A', 'four')",
        "// throw new MessageError('A', 'a comment')", "const said = \"new MessageError('a string')\"",
        'let e: ME | null = null', 'if (e instanceof ME) e = null',
        "import { MessageError as Again } from './again.js'", "throw new Again('A', 'five')",
      ].join('\n') },
    ]
    expect(walk(sources, [ME, 'messages/rpc.ts#RefusedError']).constructions)
      .toEqual({ MessageError: ['messages/a.ts:4', 'messages/a.ts:5', 'messages/a.ts:6', 'messages/a.ts:13'], RefusedError: ['messages/a.ts:7'] })
  })

  it.each([
    ['an alias', 'const E = MessageError'],
    ['a base in parentheses', 'export class Foo extends (MessageError) {}'],
    ['a base cast', 'export class Foo extends (MessageError as typeof Error) {}'],
    ['its prototype', 'const p = MessageError.prototype'],
    ['a namespace\'s, as an argument', 'Reflect.construct(model.MessageError, [])'],
    ['a namespace destructured', 'const { MessageError: E } = model'],
    ['a namespace by a computed key', "const E = model['MessageError']"],
    ['a namespace\'s import alias', 'import E = model.MessageError'],
    ['a namespace as a value', 'const m = model'],
    ['a namespace exported', 'export { model }'],
    ['a dynamic import', "const m = import('./model.js')"],
    ['a namespace re-export', "export * as ns from './model.js'"],
  ])('a class not folded yet is used only by name: %s fails (#5378)', (_shape, line) => {
    const use: Source = { path: 'messages/use.ts', text: `import { MessageError } from './model.js'\nimport * as model from './model.js'\n${line}` }
    expect(walk([MODEL, use], [ME]).findings).toEqual([{ at: 'messages/use.ts:3', rule: 'value-reference' }])
  })

  it('a namespace or a dynamic import of a module that holds a guarded name, through export * too, is used only as ns.x or in a type (#5378)', () => {
    const all: Source = { path: 'messages/all.ts', text: "export * from './model.js'" }
    const plain: Source = { path: 'messages/plain.ts', text: 'export const x = 1' }
    const use = (line: string): Finding[] => walk([MODEL, all, plain,
      { path: 'messages/use.ts', text: `import * as all from './all.js'\nimport * as plain from './plain.js'\n${line}` }], [ME]).findings
    expect(use('const { MessageError: E } = all')).toEqual([{ at: 'messages/use.ts:3', rule: 'value-reference' }])
    expect(use("const m = import('./all.js')")).toEqual([{ at: 'messages/use.ts:3', rule: 'value-reference' }])
    expect(use("throw new all.MessageError('A', 'b')\nlet e: all.MessageError | typeof all | null = null\nconst p = plain\nconst q = import('./plain.js')\n"
      + "function f(all: Record<string, unknown>) { return all['MessageError'] }")).toEqual([])
  })

  it('a module that holds a guarded name through a circle of export * holds it, whichever end is asked first (#5378)', () => {
    const a: Source = { path: 'messages/a.ts', text: "export * from './b.js'\nexport * from './model.js'" }
    const b: Source = { path: 'messages/b.ts', text: "export * from './a.js'" }
    const use: Source = { path: 'messages/use.ts', text: "import * as A from './a.js'\nimport * as B from './b.js'\nconst n = A\nconst m = B" }
    expect(walk([MODEL, a, b, use], [ME]).findings).toEqual([{ at: 'messages/use.ts:3', rule: 'value-reference' }, { at: 'messages/use.ts:4', rule: 'value-reference' }])
  })

  it('a parameter that shadows a namespace is not it: its new is not counted (#5378)', () => {
    const shadowed: Source = { path: 'messages/s.ts', text: "import * as model from './model.js'\nexport function f(model: { MessageError: typeof Error }) { return new model.MessageError('x') }" }
    const { findings, constructions } = walk([MODEL, shadowed], [ME])
    expect(findings).toEqual([])
    expect(constructions).toEqual({})
  })

  it('a class not folded yet is followed through a default export: counted when listed, an unlisted subclass when not (#5378)', () => {
    const foo: Source = { path: 'messages/foo.ts', text: "import { MessageError } from './model.js'\nexport default class FooError extends MessageError {}" }
    const use: Source = { path: 'messages/use.ts', text: "import Foo from './foo.js'\nthrow new (Foo)('A', 'b')" }
    expect(walk([MODEL, foo, use], [ME, 'messages/foo.ts#FooError'])).toMatchObject({ findings: [], constructions: { FooError: ['messages/use.ts:2'] } })
    const model: Source = { path: 'messages/model.ts', text: 'export class MessageError extends Error {}\nexport default MessageError' }
    const bar: Source = { path: 'messages/bar.ts', text: "import F from './model.js'\nexport class Bar extends F {}" }
    expect(walk([model, bar], [ME]).findings).toEqual([{ at: 'messages/bar.ts:2', rule: 'unlisted-subclass' }])
  })

  it('a class of the same name declared elsewhere is another class: not counted, not a subclass (#5378)', () => {
    const sources: Source[] = [
      MODEL,
      { path: 'other/own.ts', text: "class MessageError extends Error {}\nthrow new MessageError('own')" },
      { path: 'messages/b.ts', text: "import { MessageError } from './model.js'\nfunction f() {\n  class MessageError extends Error {}\n  return new MessageError('local')\n}\nthrow new MessageError('A', 'one')" },
    ]
    const { findings, constructions } = walk(sources, [ME])
    expect(constructions).toEqual({ MessageError: ['messages/b.ts:6'] })
    expect(findings).toEqual([])
  })

  it('the ratchet only goes down: one more fails with its sites, one fewer asks for the lower count (#5378)', () => {
    expect(ratchet({ MessageError: ['messages/a.ts:4'] }, { MessageError: 0 })).toEqual([
      'MessageError: found 1, recorded 0. Make the new line a known line (lib/knownLine.ts): messages/a.ts:4'])
    expect(ratchet({ MessageError: ['messages/a.ts:4'] }, { MessageError: 2 })).toEqual(['MessageError: found 1, recorded 2; lower it to 1'])
    expect(ratchet({}, { MessageError: 1 })).toEqual(['MessageError: found 0, recorded 1; lower it to 0'])
    expect(ratchet({ MessageError: ['messages/a.ts:4'] }, { MessageError: 1 })).toEqual([])
  })

  it('the recorded counts are the real tree\'s (#5378)', () => {
    const recorded = Object.fromEntries(Object.entries(NOT_FOLDED).map(([name, { count }]) => [name, count]))
    expect(ratchet(realWalk().constructions, recorded)).toEqual([])
  })
})
