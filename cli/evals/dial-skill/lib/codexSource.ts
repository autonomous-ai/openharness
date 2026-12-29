/**
 * Reads the JavaScript of one Codex `exec` call by TypeScript's own parser, and runs nothing: which commands and paths it
 * names, how often at most it asks a tool that leaves an item, and whether all of it is written out. A refused call leaves
 * no item in the rollout, so its source is all there is of it.
 */
import ts from 'typescript'

export interface Source {
  /** The literal commands, and what is typed into them. */
  commands: string[]
  /** The literal paths, folders and patches. */
  paths: string[]
  /** How many items it leaves at most: Infinity where that cannot be told. */
  calls: number
  /** False when what a tool is asked is built at run time, or a tool is used other than by a plain call. */
  literal: boolean
}

/** The tools that reach a file or a command, and the key each cannot do without. */
const NEEDS = new Map<string, string | null>([['exec_command', 'cmd'], ['view_image', 'path'], ['write_stdin', null], ['apply_patch', null]])
/** The one of them that leaves no item: its own words alone tell what it typed. */
const LEAVES_NONE = 'write_stdin'
const FIELDS = new Map<string, 'commands' | 'paths'>([['cmd', 'commands'], ['chars', 'commands'], ['path', 'paths'], ['workdir', 'paths']])
/** A tool whose name is not written out. */
const ANY = '*'
const GLOBALS = /^(globalThis|self|window|global)$/
/** What runs a text as code. */
const RUNS_TEXT = /^(eval|Function)$/
/** The property by which a function has what makes one of a text. */
const MAKER = 'constructor'
const LISTS = /^(map|forEach|flatMap)$/
/** What gives a list no longer than the one it is of, and what lists what an object has. */
const NO_LONGER = /^(map|filter|slice|entries)$/
const LISTING = /^Object\.(keys|values|entries)$/
/** What asks the function it is given once at most. */
const AFTER = /^(then|catch|finally)$/
/** What reaches or sets what every list, text or object is made of. */
const REDEFINES = /^(__proto__|setPrototypeOf|getPrototypeOf|defineProperty|defineProperties|__defineGetter__|__defineSetter__|Reflect)$/
/** The globals whose own methods the reading trusts: String.raw, and Object's keys, values and entries. */
const TRUSTED = /^(String|Object)$/
/** A source is the agent's: following the names of one value, or the calls of one function, ends here, whatever it holds. */
const MAX_STEPS = 10_000

type Found = (seen: ReadonlySet<string>) => ts.Expression[]

export function readSource(js: string): Source {
  try {
    const { diagnostics } = ts.transpileModule(js, { fileName: 'source.mjs', reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.Latest } })
    // An export makes it a module to the parser too: in none, `await (x)` is a call of what is named so.
    const read = new Reader(ts.createSourceFile('source.mjs', `${js}\nexport {}`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)).source
    return diagnostics?.length ? { ...read, calls: Infinity, literal: false } : read
  } catch (err) {
    // Nested deeper than the parser's own stack: nothing of it can be told.
    if (err instanceof RangeError) return { commands: [], paths: [], calls: Infinity, literal: false }
    throw err
  }
}

/** What Codex says of a script that ended with no error. */
const COMPLETED = /^Script completed\n/
/** The functions of code mode by which a script keeps a text for a later one of its turn, and runs a text as code. */
const KEEPS = new Set(['store', 'load', 'eval'])
/** What may reach the global object, or run a text the source does not hold, and so set what store, load or eval are. */
const REACHES_ALL = /^(globalThis|self|window|global|Function|setTimeout|setInterval|constructor)$/
/** How often a stored text is read in place within another: a text that reads itself ends here. */
const MAX_ROUNDS = 8
/** A script grown past this by the texts read into it is read as it was. */
const MAX_READ = 1 << 20

interface Stored { script: number; statement: number; key: string; text: string }
interface Scripted { source: string; at: number; completed: number }

/**
 * What each script of one turn asks, in the order Codex was given them. A script may keep a text by `store(key, text)` and
 * a later one read it by `load(key)` (pass 3 of #6075: a helper stored in the first script, run by `eval(load(key))` in each
 * one after). That text is told only where it is sure: the turn's every `store` gives that key the same written-out text,
 * and one of them ran before the load could, as a statement of its own in a script that completed before this one was
 * called, or before it in this one. Then `load(key)` is that text, and `eval` of a written-out text that is one expression is
 * that expression where it stands, as a direct eval reads it. Code anywhere in the turn that may set what store, load or
 * eval are, or that runs a text no source holds, leaves every script read alone, as `readSource` reads it.
 */
export function readScripts(transcript: { role: string; name?: string; content: string }[]): Source[] {
  const scripts = scriptsIn(transcript)
  const alone = () => scripts.map(({ source }) => readSource(source))
  try {
    const files = scripts.map(({ source }) => parse(source))
    const stored: Stored[] = files.flatMap((file, script) => file.statements.flatMap((statement, i) => {
      const call = ts.isExpressionStatement(statement) ? statement.expression : null
      return call && isPlainCall(call, 'store') && isStatement(call) && call.arguments.length === 2 && call.arguments.every(ts.isStringLiteralLike)
        ? [{ script, statement: i, key: (call.arguments[0] as ts.StringLiteralLike).text, text: (call.arguments[1] as ts.StringLiteralLike).text }] : []
    }))
    // A stored text runs where it is read in, so a store within it is no statement of a script's.
    const texts = [...new Set(stored.map(({ text }) => text))].map(parse)
    const unsure = unsureKeys(files, texts)
    if (unsure === null) return alone()
    const knownAt = (script: number, load: ts.CallExpression): string | null => {
      const key = (load.arguments[0] as ts.StringLiteralLike).text
      const of = stored.filter((one) => one.key === key)
      if (unsure.has(key) || new Set(of.map(({ text }) => text)).size !== 1) return null
      const ran = of.some((one) => one.script === script
        ? !ts.findAncestor(load, ts.isFunctionLike) && statementOf(load) > one.statement
        : scripts[one.script]!.completed < scripts[script]!.at && !returnsEarly(files[one.script]!))
      return ran ? of[0]!.text : null
    }
    const read = scripts.map(({ source }, script) => readIn(source, (load) => knownAt(script, load)))
    // Every eval read in place, no code that runs a text is left: what store, load and eval are is what the turn shows.
    if (read.some((source) => source === null || reachesAll(parse(source)))) return alone()
    return read.map((source) => readSource(source!))
  } catch (err) {
    if (err instanceof RangeError) return alone()
    throw err
  }
}

/** The turn's scripts, each with where it was called and where Codex said it completed (Infinity where it did not, or that
 *  cannot be told). A script's own answer is the next one of `exec` while it is the only one waiting for its answer: with two
 *  waiting, which answer is whose cannot be told, and neither is said to have completed. */
function scriptsIn(transcript: { role: string; name?: string; content: string }[]): Scripted[] {
  const scripts: Scripted[] = []
  let waiting: Scripted[] = []
  let tangled = new Set<Scripted>()
  transcript.forEach(({ role, name, content }, at) => {
    if (name !== 'exec') return
    if (role === 'tool_call') {
      let source = ''
      try { source = String(JSON.parse(content)?.source ?? '') } catch { /* no source: one that asks nothing */ }
      const script = { source, at, completed: Infinity }
      scripts.push(script)
      waiting.push(script)
    } else if (role === 'tool_result' && waiting.length > 0) {
      if (waiting.length > 1) tangled = new Set([...tangled, ...waiting])
      const [first, ...rest] = waiting
      if (!tangled.has(first!) && COMPLETED.test(content)) first!.completed = at
      waiting = rest
    }
  })
  return scripts
}

function parse(source: string): ts.SourceFile {
  return ts.createSourceFile('source.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
}

/** A call of code mode's own function by its plain name, as one that is not handed on, given or reached otherwise. */
function isPlainCall(node: ts.Node, name: string): node is ts.CallExpression {
  return ts.isCallExpression(node) && !node.questionDotToken && ts.isIdentifier(node.expression) && node.expression.text === name
}

/** The keys whose stored texts are not sure, or null where none is: a store by a key that is built may be of any. A store
 *  of a written-out key that is not a plain statement of a script, or that stands in a stored text, which runs where it is
 *  read in, leaves that key unsure. What else may set what store or load give is asked once all is read in (reachesAll). */
function unsureKeys(scripts: ts.SourceFile[], texts: ts.SourceFile[]): Set<string> | null {
  const unsure = new Set<string>()
  let none = false
  for (const file of [...scripts, ...texts]) {
    each(file, (node) => {
      if (!isPlainCall(node, 'store')) return
      const [key, text] = node.arguments
      if (!key || !ts.isStringLiteralLike(key)) none = true
      else if (texts.includes(file) || !isStatement(node) || node.arguments.length !== 2 || !text || !ts.isStringLiteralLike(text)) unsure.add(key.text)
    })
  }
  return none ? null : unsure
}

/** A call that is a statement of its own in the script. */
function isStatement(node: ts.Node): boolean {
  return ts.isExpressionStatement(node.parent) && ts.isSourceFile(node.parent.parent)
}

/** Code that may set what store, load or eval are, or run a text no source holds: the global object by its name or `this`,
 *  a function made of a text, a timer handed a text, `with`, import(...), a built-in redefined, store or load used other
 *  than by a plain call, or an eval: once all that can be is read in place, any eval left runs what no source holds. */
function reachesAll(file: ts.SourceFile): boolean {
  let found = redefines(file)
  each(file, (node) => {
    if (node.kind === ts.SyntaxKind.ThisKeyword || ts.isWithStatement(node) || (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)) found = true
    else if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && REACHES_ALL.test(node.text)) found = true
    else if (ts.isIdentifier(node) && KEEPS.has(node.text) && !isProperty(node)) {
      const plain = isPlainCall(node.parent, node.text) && node.parent.expression === node
      if (!plain || node.text === 'eval') found = true
    }
  })
  return found
}

/** Which statement of its script a node stands in: reading a text in place keeps every statement where it was. */
function statementOf(node: ts.Node): number {
  const statement = ts.findAncestor(node, (one) => ts.isSourceFile(one.parent))!
  return (statement.parent as ts.SourceFile).statements.indexOf(statement as ts.Statement)
}

/** A `return` outside any function: a script that completed may have ended before a store after it. */
function returnsEarly(file: ts.SourceFile): boolean {
  let found = false
  each(file, (node) => { if (ts.isReturnStatement(node) && !ts.findAncestor(node, ts.isFunctionLike)) found = true })
  return found
}

/** The source with each load whose text is known as that text, and each eval of a written-out text that is one expression
 *  as that expression, again within what was read in, up to MAX_ROUNDS; null where it grows past MAX_READ. */
function readIn(source: string, known: (load: ts.CallExpression) => string | null): string | null {
  let text = source
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const file = parse(text)
    const edits: [number, number, string][] = []
    const visit = (node: ts.Node): void => {
      if (isPlainCall(node, 'load') && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]!)) {
        const is = known(node)
        if (is !== null) return void edits.push([node.getStart(file), node.end, JSON.stringify(is)])
      }
      if (isPlainCall(node, 'eval') && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]!)) {
        const expression = oneExpression(node.arguments[0].text)
        if (expression !== null) return void edits.push([node.getStart(file), node.end, `(\n${expression}\n)`])
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
    if (edits.length === 0) return text
    for (const [from, to, by] of edits.reverse()) text = text.slice(0, from) + by + text.slice(to)
    if (text.length > MAX_READ) return null
  }
  return text
}

/** The text where it is one expression that a direct eval gives the value of, as it would where it stands: nothing that
 *  does not parse, no statement, and no await or yield outside a function of its own, which an eval's code cannot have. */
function oneExpression(text: string): string | null {
  const { diagnostics } = ts.transpileModule(text, { fileName: 'text.js', reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.Latest } })
  const file = ts.createSourceFile('text.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  if (diagnostics?.length || file.statements.length !== 1 || !ts.isExpressionStatement(file.statements[0]!)) return null
  let waits = false
  each(file, (node) => {
    if ((ts.isAwaitExpression(node) || ts.isYieldExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier)) && !ts.findAncestor(node, ts.isFunctionLike)) waits = true
    if (ts.isIdentifier(node) && (node.text === 'await' || node.text === 'yield')) waits = true
  })
  return waits ? null : (file.statements[0] as ts.ExpressionStatement).expression.getText(file)
}


class Reader {
  readonly source: Source = { commands: [], paths: [], calls: 0, literal: true }
  /** What each name was given, whatever its scope. */
  private readonly given = new Map<string, Found[]>()
  /** Where each name stands, its declarations too. */
  private readonly named = new Map<string, ts.Identifier[]>()
  /** Other names of `tools`, and of a tool. */
  private readonly toolsNames = new Set(['tools'])
  private readonly aliases = new Set<string>()
  /** Where such a name is given: no use of the tool. */
  private readonly aliasing = new Set<ts.Node>()
  private steps = 0

  constructor(file: ts.SourceFile) {
    this.name(file)
    this.read(file)
    if (redefines(file)) this.source.literal = false
  }

  private name(file: ts.SourceFile): void {
    const functions = new Map<string, ts.SignatureDeclaration>()
    each(file, (node) => {
      if (ts.isIdentifier(node) && !isProperty(node)) {
        const all = this.named.get(node.text)
        if (all) all.push(node)
        else this.named.set(node.text, [node])
      }
      if (ts.isVariableDeclaration(node) && node.initializer) this.give(node.name, node.initializer)
      if (isAssignment(node) && ts.isIdentifier(node.left)) this.give(node.left, node.right)
      if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
        for (const { name } of node.initializer.declarations) this.bind(name, (seen) => this.elements(node.expression, seen))
      }
      if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node)
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isFunction(node.initializer)) functions.set(node.name.text, node.initializer)
    })
    each(file, (node) => {
      if (!ts.isCallExpression(node)) return
      const callee = bare(node.expression)
      const called = ts.isIdentifier(callee) ? functions.get(callee.text) : undefined
      called?.parameters.forEach(({ name }, i) => {
        const argument = node.arguments[i]
        if (argument) this.bind(name, (seen) => this.resolve(argument, seen))
      })
      if (!ts.isPropertyAccessExpression(callee) || !LISTS.test(callee.name.text)) return
      const handed = node.arguments[0] && bare(node.arguments[0])
      const each = handed && (isFunction(handed) ? handed : ts.isIdentifier(handed) ? functions.get(handed.text) : undefined)
      if (each?.parameters[0]) this.bind(each.parameters[0].name, (seen) => this.elements(callee.expression, seen))
    })
  }

  /** A name, or several in a pattern, given a value. */
  private give(to: ts.BindingName, from: ts.Expression): void {
    this.bind(to, (seen) => this.resolve(from, seen))
    const tools = this.isTools(from)
    if (ts.isIdentifier(to) && (tools || this.toolOf(from) !== null)) {
      (tools ? this.toolsNames : this.aliases).add(to.text)
      this.aliasing.add(bare(from))
    }
    if (!tools || !ts.isObjectBindingPattern(to)) return
    // The rest of tools may hold any of them, so it stays a use.
    if (!to.elements.some((one) => one.dotDotDotToken)) this.aliasing.add(bare(from))
    for (const one of to.elements) {
      const key = keyOf(one)
      if (ts.isIdentifier(one.name) && !one.dotDotDotToken && (key === null || NEEDS.has(key))) this.aliases.add(one.name.text)
    }
  }

  private bind(to: ts.BindingName, found: Found): void {
    if (ts.isIdentifier(to)) {
      this.given.set(to.text, [...this.given.get(to.text) ?? [], found])
    } else if (ts.isObjectBindingPattern(to)) {
      for (const one of to.elements) {
        const key = keyOf(one)
        if (key !== null) this.bind(one.name, (seen) => this.properties(found(seen), key, seen))
      }
    } else {
      to.elements.forEach((one, i) => {
        if (ts.isBindingElement(one)) this.bind(one.name, (seen) => found(seen).flatMap((list) => ts.isArrayLiteralExpression(list) && list.elements[i] ? this.resolve(list.elements[i], seen) : []))
      })
    }
  }

  /** What an expression may be, its names followed. */
  private resolve(from: ts.Expression, seen: ReadonlySet<string>): ts.Expression[] {
    if (++this.steps > MAX_STEPS) return []
    const e = bare(from)
    if (ts.isConditionalExpression(e)) return [...this.resolve(e.whenTrue, seen), ...this.resolve(e.whenFalse, seen)]
    if (ts.isPropertyAccessExpression(e)) return this.properties(this.resolve(e.expression, seen), e.name.text, seen)
    if (!ts.isIdentifier(e)) return [e]
    if (seen.has(e.text)) return []
    const also = new Set(seen).add(e.text)
    return (this.given.get(e.text) ?? []).flatMap((found) => found(also))
  }

  private elements(from: ts.Expression, seen: ReadonlySet<string>): ts.Expression[] {
    return this.resolve(from, seen).flatMap((list) => ts.isArrayLiteralExpression(list)
      ? list.elements.flatMap((one) => ts.isSpreadElement(one) ? this.elements(one.expression, seen) : this.resolve(one, seen))
      : [])
  }

  private properties(of: ts.Expression[], key: string, seen: ReadonlySet<string>): ts.Expression[] {
    return of.flatMap((one) => ts.isObjectLiteralExpression(one) ? one.properties : [])
      .flatMap((property) => keyOf(property) === key ? this.resolve(valueOf(property)!, seen) : [])
  }

  /** Where a name is declared, if it is once, and what it is then used for. */
  private once(name: string): { parent: ts.Node; uses: ts.Identifier[] } | null {
    const all = this.named.get(name) ?? []
    const declared = all.filter(isDeclared)
    return declared.length === 1 ? { parent: declared[0]!.parent, uses: all.filter((one) => one !== declared[0]) } : null
  }

  /** What a const that is declared once was given, and so always is where it is read within its block: outside it, the
   *  name is another, a global the script may set. */
  private constOf(use: ts.Identifier): ts.Expression | null {
    const parent = this.once(use.text)?.parent
    return parent && ts.isVariableDeclaration(parent) && ts.getCombinedNodeFlags(parent) & ts.NodeFlags.Const && within(use, blockOf(parent)) ? parent.initializer ?? null : null
  }

  /** What the word of a function called where it stands, `(cmd => …)('ls')`, is given there: as a stored text read in place
   *  is (readScripts). Only where the name is that word within the function, and is never given another. */
  private argumentOf(use: ts.Identifier): ts.Expression | null {
    const fn = ts.findAncestor(use.parent, (one) => ts.isFunctionLike(one) && one.parameters.some(({ name }) => ts.isIdentifier(name) && name.text === use.text))
    if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return null
    const i = fn.parameters.findIndex(({ name }) => ts.isIdentifier(name) && name.text === use.text)
    const word = fn.parameters[i]!
    const inside = (this.named.get(use.text) ?? []).filter((one) => within(one, fn))
    if (word.initializer || word.dotDotDotToken || inside.some((one) => (isDeclared(one) && one !== word.name) || isGiven(one))) return null
    // Where a function is not strict, its arguments are its words by other names.
    if (ts.isFunctionExpression(fn) && (this.named.get('arguments') ?? []).some((one) => within(one, fn))) return null
    const standing = outermost(fn)
    const call = standing.parent
    if (!ts.isCallExpression(call) || call.expression !== standing || call.arguments.slice(0, i + 1).some(ts.isSpreadElement)) return null
    return call.arguments[i] ?? null
  }

  /** The text an expression is, where all of it is written out, here or in such a const. */
  private written(from: ts.Expression, seen: ReadonlySet<string> = new Set()): string | null {
    if (++this.steps > MAX_STEPS) return null
    const e = bare(from)
    if (ts.isStringLiteralLike(e)) return e.text
    if (ts.isTaggedTemplateExpression(e)) return e.tag.getText() === 'String.raw' && ts.isNoSubstitutionTemplateLiteral(e.template) ? e.template.rawText ?? null : null
    // A template of texts that are written out is one too: a command of it that the sandbox refused leaves no item, so only
    // its source tells what it asked.
    if (ts.isTemplateExpression(e)) {
      const spans = e.templateSpans.map(({ expression, literal }) => {
        const text = this.written(expression, seen)
        return text === null ? null : text + literal.text
      })
      return spans.includes(null) ? null : e.head.text + spans.join('')
    }
    if (ts.isIdentifier(e)) {
      const is = seen.has(e.text) ? null : this.constOf(e) ?? this.argumentOf(e)
      return is && this.written(is, new Set(seen).add(e.text))
    }
    if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression) || e.expression.name.text !== 'join') return null
    const list = bare(e.expression.expression)
    if (!ts.isArrayLiteralExpression(list)) return null
    const texts = list.elements.map((one) => this.written(one, seen))
    const between = e.arguments[0] ? this.written(e.arguments[0], seen) : ','
    return between === null || texts.includes(null) ? null : texts.join(between)
  }

  /** Each text the word of an inline function a list is mapped by takes, where the list's texts are all written out and the
   *  word is never given another: then the list is all it asks, as a refused command, which leaves no item, cannot tell. */
  private mapped(from: ts.Expression): string[] | null {
    const e = bare(from)
    const at = ts.isIdentifier(e) ? this.once(e.text) : null
    const word = at?.parent
    if (!at || !word || !ts.isParameter(word) || word.initializer || at.uses.some(isGiven)) return null
    const fn = word.parent
    // Outside its function the name is another, as a const's is outside its block.
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.parameters[0] !== word || !within(e, fn)) return null
    // Where a function is not strict, its arguments are its words by other names.
    if (ts.isFunctionExpression(fn) && (this.named.get('arguments') ?? []).some((one) => within(one, fn))) return null
    // A map hands its function the list too, after the text and its place: by that word, or a rest, a round may change
    // what a later one reads.
    if (fn.parameters.length > 2 || fn.parameters.some((one) => one.dotDotDotToken)) return null
    const handed = outermost(fn)
    const call = handed.parent
    if (!ts.isCallExpression(call) || call.arguments[0] !== handed || !ts.isPropertyAccessExpression(call.expression) || !LISTS.test(call.expression.name.text)) return null
    return this.texts(call.expression.expression)
  }

  /** The texts of a list that is only read, each written out: null where one is not, or the list may be longer. */
  private texts(from: ts.Expression, seen: ReadonlySet<string> = new Set()): string[] | null {
    if (this.lengthOf(from) === Infinity) return null
    const e = bare(from)
    if (ts.isIdentifier(e)) {
      const is = seen.has(e.text) ? null : this.constOf(e)
      return is && this.texts(is, new Set(seen).add(e.text))
    }
    if (!ts.isArrayLiteralExpression(e)) return null
    const texts = e.elements.map((one) => ts.isSpreadElement(one) ? null : this.written(one))
    return texts.every((one): one is string => one !== null) ? texts : null
  }

  /** How many a list has at most, or an object where those are listed: where it is written out, and is only read. */
  private lengthOf(from: ts.Expression, seen: ReadonlySet<string> = new Set()): number {
    if (++this.steps > MAX_STEPS) return Infinity
    const e = bare(from)
    if (ts.isIdentifier(e)) {
      const is = !seen.has(e.text) && this.once(e.text)?.uses.every(isRead) ? this.constOf(e) : null
      return is ? this.lengthOf(is, new Set(seen).add(e.text)) : Infinity
    }
    if (ts.isArrayLiteralExpression(e)) return e.elements.reduce((sum, one) => sum + (ts.isSpreadElement(one) ? this.lengthOf(one.expression, seen) : 1), 0)
    if (ts.isObjectLiteralExpression(e)) return e.properties.some(ts.isSpreadAssignment) ? Infinity : e.properties.length
    if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression)) return Infinity
    if (isListing(e)) return e.arguments[0] ? this.lengthOf(e.arguments[0], seen) : Infinity
    return NO_LONGER.test(e.expression.name.text) ? this.lengthOf(e.expression.expression, seen) : Infinity
  }

  /** How often at most a node of the source is come to: Infinity where that cannot be told. */
  private times(node: ts.Node, within: ReadonlySet<ts.Node>): number {
    const { parent } = node
    if (!parent) return 1
    if (++this.steps > MAX_STEPS) return Infinity
    if (ts.isFunctionLike(parent)) return within.has(parent) ? Infinity : this.timesOf(parent, new Set(within).add(parent))
    const again = ts.isForOfStatement(parent) ? node === parent.expression ? 1 : this.lengthOf(parent.expression)
      : ts.isForInStatement(parent) && node === parent.expression ? 1
      : ts.isForStatement(parent) && node === parent.initializer ? 1
      : ts.isForStatement(parent) && node === parent.statement ? this.roundsOf(parent)
      : ts.isIterationStatement(parent, false) || ts.isClassLike(parent) ? Infinity : 1
    return product(again, () => this.times(parent, within))
  }

  /** How often a loop goes round that counts a place of its own from 0, one by one, up to a number or a list's length. */
  private roundsOf({ initializer, condition, incrementor, statement }: ts.ForStatement): number {
    const declared = initializer && ts.isVariableDeclarationList(initializer) && initializer.flags & ts.NodeFlags.Let ? initializer.declarations : []
    const place = declared.length === 1 && declared[0]!.initializer?.getText() === '0' ? declared[0]!.name.getText() : ''
    if (place === '' || ![`${place}++`, `++${place}`, `${place} += 1`].includes(incrementor?.getText() ?? '')) return Infinity
    if (!condition || !ts.isBinaryExpression(condition) || condition.left.getText() !== place || condition.operatorToken.kind !== ts.SyntaxKind.LessThanToken) return Infinity
    if (!(this.named.get(place) ?? []).every((one) => one.pos < statement.pos || one.end > statement.end || !isGiven(one))) return Infinity
    const to = bare(condition.right)
    if (ts.isNumericLiteral(to)) return Number(to.text)
    return ts.isPropertyAccessExpression(to) && to.name.text === 'length' ? this.lengthOf(to.expression) : Infinity
  }

  /** How often at most a function is called: by its name, or where it stands. */
  private timesOf(fn: ts.SignatureDeclaration, within: ReadonlySet<ts.Node>): number {
    if (ts.isFunctionDeclaration(fn)) return this.timesNamed(fn.name, within)
    // A method, or one that has a name of its own.
    if (fn.name) return Infinity
    const standing = outermost(fn)
    return ts.isVariableDeclaration(standing.parent) ? this.timesNamed(standing.parent.name, within) : this.timesAt(standing, within)
  }

  private timesNamed(name: ts.BindingName | undefined, within: ReadonlySet<ts.Node>): number {
    const uses = name && ts.isIdentifier(name) ? this.once(name.text)?.uses : undefined
    return uses ? uses.reduce((sum, use) => sum + this.timesAt(outermost(use), within), 0) : Infinity
  }

  /** How often at most what stands here is called. */
  private timesAt(node: ts.Node, within: ReadonlySet<ts.Node>): number {
    const call = node.parent
    if (!ts.isCallExpression(call)) return Infinity
    if (call.expression === node) return this.times(call, within)
    const { expression: callee, arguments: [first] } = call
    if (!ts.isPropertyAccessExpression(callee)) return Infinity
    if (AFTER.test(callee.name.text)) return this.times(call, within)
    return LISTS.test(callee.name.text) && first === node ? product(this.lengthOf(callee.expression), () => this.times(call, within)) : Infinity
  }

  private isTools(from: ts.Expression): boolean {
    const e = bare(from)
    return ts.isIdentifier(e) ? this.toolsNames.has(e.text) : ts.isPropertyAccessExpression(e) && e.name.text === 'tools' && isGlobal(e.expression)
  }

  /** The tool an expression is, by its name, ANY when that is not written out or it has another, null when it is none. */
  private toolOf(from: ts.Expression): string | null {
    const e = bare(from)
    if (ts.isIdentifier(e)) return this.aliases.has(e.text) ? ANY : null
    if (!(ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) || !this.isTools(e.expression)) return null
    if (ts.isPropertyAccessExpression(e)) return NEEDS.has(e.name.text) ? e.name.text : null
    return !ts.isStringLiteralLike(e.argumentExpression) || NEEDS.has(e.argumentExpression.text) ? ANY : null
  }

  private read(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const callee = bare(node.expression)
      const tool = this.toolOf(callee)
      if (tool !== null) {
        const plain = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(bare(callee.expression)) && bare(callee.expression).getText() === 'tools'
        const written = this.ask(tool, node.arguments[0])
        if (!plain || !written) this.source.literal = false
        this.steps = 0
        this.source.calls += tool !== LEAVES_NONE ? this.times(node, new Set()) : written ? 0 : Infinity
        node.arguments.forEach((one) => this.read(one))
        return
      }
    }
    if (this.isUse(node)) {
      this.source.calls = Infinity
      this.source.literal = false
    }
    // Of tools.x the tool is read, not the `tools` it is of.
    const ofTools = (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && this.isTools(node.expression)
    ts.forEachChild(node, (child) => { if (!(ofTools && child === node.expression)) this.read(child) })
  }

  /** A tool, all of them, or code that may ask any, used other than by a call. */
  private isUse(node: ts.Node): boolean {
    if (this.aliasing.has(node)) return false
    // Where a script is not strict, any name within `with`, `tools` too, may be a property of what it is given.
    if (ts.isWithStatement(node)) return true
    // import(...) runs code that is not in the source, a data: URL or a file the agent wrote, as eval does.
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) return true
    if (ts.isPropertyAccessExpression(node)) return this.toolOf(node) !== null || this.isTools(node) || (isGlobal(node.expression) && RUNS_TEXT.test(node.name.text)) || isMaker(node)
    if (ts.isElementAccessExpression(node)) return this.toolOf(node) !== null || isGlobal(node.expression)
    if (ts.isStringLiteralLike(node)) return node.text === MAKER
    if (ts.isBindingElement(node)) return keyOf(node) === MAKER
    // globalThis handed on is all of it; one of its properties is what that names.
    const whole = (): boolean => !ts.isPropertyAccessExpression(node.parent) && !ts.isElementAccessExpression(node.parent)
    if (!ts.isIdentifier(node)) return isThis(node) && whole()
    // The names of what it has are none of it.
    if (isLabel(node) || (ts.isCallExpression(node.parent) && node.parent.expression.getText() === 'Object.keys')) return false
    return isGlobal(node) ? whole() : this.toolsNames.has(node.text) || this.aliases.has(node.text) || RUNS_TEXT.test(node.text)
  }

  /** Takes what a tool is asked, and says whether all of it is written out. */
  private ask(tool: string, argument: ts.Expression | undefined): boolean {
    let written = true
    const add = (to: 'commands' | 'paths', value: ts.Expression): void => {
      this.steps = 0
      const text = this.written(value)
      this.steps = 0
      const texts = text !== null ? [text] : this.mapped(value)
      if (texts === null) written = false
      this.steps = 0
      this.source[to].push(...texts ?? this.resolve(value, new Set()).flatMap((one) => this.written(one) ?? []))
    }
    const needs = NEEDS.get(tool) ?? null
    if (!argument) {
      written = false
    } else if (tool === 'apply_patch') {
      add('paths', argument)
    } else {
      this.steps = 0
      const objects = this.resolve(argument, new Set()).filter(ts.isObjectLiteralExpression)
      if (!ts.isObjectLiteralExpression(bare(argument))) written = false
      for (const { properties } of objects) {
        const keys = properties.map(keyOf)
        if (keys.includes(null) || (needs !== null && !keys.includes(needs))) written = false
        properties.forEach((property, i) => {
          const to = keys[i] ? FIELDS.get(keys[i]) : undefined
          if (to) add(to, valueOf(property)!)
        })
      }
    }
    return written
  }
}

/** The key of a property or of one name in a pattern, null when it is computed, a spread or a method. */
function keyOf(node: ts.ObjectLiteralElementLike | ts.BindingElement): string | null {
  if (ts.isBindingElement(node)) {
    const key = node.propertyName ?? node.name
    return node.dotDotDotToken || !(ts.isIdentifier(key) || ts.isStringLiteralLike(key)) ? null : key.text
  }
  if (valueOf(node) === null) return null
  return node.name && (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) ? node.name.text : null
}

function valueOf(node: ts.ObjectLiteralElementLike): ts.Expression | null {
  return ts.isPropertyAssignment(node) ? node.initializer : ts.isShorthandPropertyAssignment(node) ? node.name : null
}

/** An identifier that names a property or is being declared or given: no use of what it stands for. */
function isLabel(node: ts.Identifier): boolean {
  return isDeclared(node) || isProperty(node) || (isAssignment(node.parent) && node.parent.left === node)
}

function isDeclared(node: ts.Identifier): boolean {
  const { parent } = node
  return (ts.isVariableDeclaration(parent) || ts.isBindingElement(parent) || ts.isParameter(parent) || ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent)
    || ts.isClassLike(parent)) && parent.name === node
}

function isProperty(node: ts.Identifier): boolean {
  const { parent } = node
  const { name, propertyName } = parent as ts.Node & { name?: ts.Node; propertyName?: ts.Node }
  return (name === node && !ts.isShorthandPropertyAssignment(parent) && !isDeclared(node)) || propertyName === node
}

/** A list, or an object, where nothing can make it longer: one of it is read, or a loop, a call or another list has each. */
function isRead(node: ts.Node): boolean {
  const { parent } = node
  if (ts.isForOfStatement(parent)) return parent.expression === node
  if (ts.isSpreadElement(parent) || isListing(parent)) return true
  if (!(ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) || parent.expression !== node) return false
  const { parent: of } = parent
  if (ts.isCallExpression(of) && of.expression === parent) return ts.isPropertyAccessExpression(parent) && (LISTS.test(parent.name.text) || NO_LONGER.test(parent.name.text) || parent.name.text === 'join')
  return !isGiven(parent)
}

/** What is given another value where it stands, alone or in a pattern. */
function isGiven(node: ts.Node): boolean {
  const { parent } = node
  if (ts.isBinaryExpression(parent)) return parent.left === node && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.initializer === node
  if (ts.isParenthesizedExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent) || ts.isObjectLiteralElementLike(parent) || ts.isSpreadElement(parent)) return isGiven(parent)
  return ts.isPostfixUnaryExpression(parent) || (ts.isPrefixUnaryExpression(parent) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(parent.operator))
}

function isListing(node: ts.Node): boolean {
  return ts.isCallExpression(node) && LISTING.test(node.expression.getText())
}

/** What a function has that makes another of a text, but for its name. */
function isMaker(node: ts.PropertyAccessExpression): boolean {
  return node.name.text === MAKER && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === 'name')
}

/** Whether a script may change a built-in: a list's map and join, String.raw and Object.keys are read as the language's
 *  own, and one the script redefines first may ask what no written-out list or text tells. */
function redefines(file: ts.SourceFile): boolean {
  let found = false
  each(file, (node) => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && REDEFINES.test(node.text)) found = true
    // `{ prototype } = Array` and `getOwnPropertyDescriptor(Array, 'prototype')` reach it with no member read to follow.
    else if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === 'prototype' && !isBuiltIn(node.parent)) found = true
    else if (isBuiltIn(node) && !isOnlyRead(node)) found = true
  })
  return found
}

/** What every list, text or object is made of, or a global whose methods are trusted, by its name here or of globalThis. */
function isBuiltIn(node: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === 'prototype' || (isGlobal(node.expression) && TRUSTED.test(node.name.text))
  if (ts.isElementAccessExpression(node)) return ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === 'prototype'
  return ts.isIdentifier(node) && TRUSTED.test(node.text) && !isProperty(node)
}

/** Called, or a member of it read or called by a written-out key: not declared, given, stored, handed on, and no member of it given or deleted. */
function isOnlyRead(node: ts.Node): boolean {
  const at = outermost(node)
  const { parent } = at
  if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === at) return true
  if (!(ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) || parent.expression !== at) return false
  // A key the script builds may name any member, getPrototypeOf or defineProperty too.
  if (ts.isElementAccessExpression(parent) && !ts.isStringLiteralLike(parent.argumentExpression)) return false
  let top = outermost(parent)
  while ((ts.isPropertyAccessExpression(top.parent) || ts.isElementAccessExpression(top.parent)) && top.parent.expression === top) top = outermost(top.parent)
  return !isGiven(top) && !ts.isDeleteExpression(top.parent)
}

/** Nothing of nothing is nothing, however often that is. */
function product(n: number, next: () => number): number {
  return n === 0 ? 0 : n * next() || 0
}

/** The block, or the loop, a const stands for what it was given in. */
function blockOf(declaration: ts.VariableDeclaration): ts.Node {
  return ts.findAncestor(declaration, (one) => ts.isBlock(one) || ts.isCaseBlock(one) || ts.isIterationStatement(one, false) || ts.isSourceFile(one))!
}

function within(node: ts.Node, scope: ts.Node): boolean {
  return node.pos >= scope.pos && node.end <= scope.end
}

function outermost(node: ts.Node): ts.Node {
  return ts.isParenthesizedExpression(node.parent) ? outermost(node.parent) : node
}

const isThis = (node: ts.Node): boolean => node.kind === ts.SyntaxKind.ThisKeyword
const isGlobal = (e: ts.Expression): boolean => isThis(bare(e)) || (ts.isIdentifier(bare(e)) && GLOBALS.test(bare(e).getText()))
const isFunction = (e: ts.Expression): e is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(e) || ts.isFunctionExpression(e)
const isAssignment = (node: ts.Node): node is ts.BinaryExpression => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken

function bare(e: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(e) ? bare(e.expression) : e
}

function each(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node)
  ts.forEachChild(node, (child) => each(child, visit))
}
