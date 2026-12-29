import { OPEN_COMMANDS_BYTES } from '../worker/liveProtocol.js'

/**
 * The commands a script of Codex's (code mode) can ask the shell for, read from its words and never run: each to its letter,
 * those that may never be reached too. Null where one can't be told (#6258). Only the plain forms scripts are mostly written
 * in are read, as an engine of JavaScript reads them, and anything else makes the whole of it null: the `tools` are met in a
 * call by name alone, a shell's command written out there, and no name of the script's leads to them, or to code made of
 * words, in any other way.
 * A script not read here costs its card a yes from afar and never gives one: no form is added but one people are counted to meet.
 */
export function scriptCommands(source: string): readonly string[] | null {
  if (source.length > SCRIPT_MAX) return null
  // Read twice: a name counts as its words only where the whole script gives it once. Any error is null too, so that no
  // script a model wrote stops the read of its record.
  try {
    const names = new Map<string, Name>()
    new Script(source, names, false).read()
    return new Script(source, names, true).read()
  } catch { return null }
}

const SCRIPT_MAX = 128 * 1024, CALLS_MAX = 32, DEPTH_MAX = 60
/** A function's names in brackets are looked for within so many tokens; one of more is not known. */
const PARAMETERS_MAX = 64
const unknown = (): never => { throw new Error('not known from the script') }

/** `text`: a name, a mark or a number as written; a string's words. A template is its first backtick. */
interface Token { kind: 'name' | 'number' | 'string' | 'mark' | 'end'; text: string; newline: boolean; from: number; to: number }
/** What a name is given where it is made, over the whole script: how many times, as what, and whether it is given more later. */
interface Name { made: number; kinds: Set<Kind>; changed: boolean }
/** `words`: a constant. `count`: a loop's own number. `settle`: a new promise's, to be called in time. */
type Kind = 'words' | 'count' | 'settle' | 'other'
/** What was read: the words it stands for, if they are known; the name it is, if it is no more than one; a number alone. */
interface Value { words?: string; name?: string; number?: true }

const RESERVED = new Set(['arguments', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else',
  'enum', 'eval', 'export', 'extends', 'false', 'finally', 'for', 'function', 'get', 'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new',
  'null', 'of', 'package', 'private', 'protected', 'public', 'return', 'set', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof',
  'undefined', 'using', 'var', 'void', 'while', 'with', 'yield'])
// What a script finds there: called or handed on, read only for these under a name, or made by `new`.
const GIVEN = new Set(['text', 'image', 'audio', 'generatedImage', 'notify', 'exit', 'yield_control', 'clearTimeout', 'String', 'Number', 'Boolean', 'parseInt',
  'parseFloat', 'isNaN', 'ALL_TOOLS'])
const UNDER: Record<string, ReadonlySet<string>> = {
  JSON: new Set(['stringify', 'parse']), Promise: new Set(['all', 'allSettled', 'any', 'race', 'resolve']), Object: new Set(['entries', 'keys', 'values']),
  Array: new Set(['from', 'isArray']), Math: new Set(['ceil', 'floor', 'max', 'min', 'round']), Date: new Set(['now']),
}
const MADE = new Set(['Error', 'Map', 'Promise', 'Set'])
const OWN = new Set([...GIVEN, ...Object.keys(UNDER), ...MADE, 'tools', 'setTimeout', 'NaN', 'Infinity'])
/** Names under which any value has a maker of functions, or that an engine asks a value for by itself. */
const NEVER = /^(?:__.*|apply|bind|call|callee|caller|constructor|prepareStackTrace|prototype|then|toJSON|toLocaleString|toString|valueOf|hasOwnProperty|isPrototypeOf|propertyIsEnumerable)$/
/** What a command's call may say besides: none of it changes which command is asked for. A `shell` does. */
const FIELDS = new Set(['cmd', 'environment_id', 'justification', 'login', 'max_output_tokens', 'prefix_rule', 'sandbox_permissions', 'tty', 'workdir', 'yield_time_ms'])
const BETWEEN = new Set(['+', '-', '*', '/', '%', '<', '>', '<=', '>=', '==', '!=', '===', '!==', '&&', '||', '??'])
const MARK_RE = /\.\.\.|=>|[=!]==?|[<>]=|\?\.(?!\d)|\+\+|--|(?:&&|\|\||\?\?|\*\*|>>>|<<|>>|[-+*%&|^/])=|&&|\|\||\?\?|\*\*|>>>|<<|>>|[{}()[\];,<>+\-*%&|^!~?:=./`]/y
const NUMBER_RE = /(?:0|[1-9](?:_?\d)*)(?:\.\d+)?(?![\w$.\\]|[^\0-\x7f])/y
const NAME_RE = /[a-z_$][\w$]*(?![\\]|[^\0-\x7f])/iy
const REGEX_RE = /\/(?![*/])(?:[^\\/[\n\r\u2028\u2029]|\\[^\n\r\u2028\u2029]|\[(?:[^\\\]\n\r\u2028\u2029]|\\[^\n\r\u2028\u2029])*\])+\/[dgimsuy]*(?![\w$\\]|[^\0-\x7f])/y

/** One reading of a script from its start, each token read only once the one before it says what it can be. */
class Script {
  private at = 0
  private next?: Token
  private depth = 0
  private calls = 0
  private readonly said: string[] = []
  /** The names made so far that can be seen from here, the innermost last, a constant's with its words. */
  private readonly scopes: Array<Map<string, string | undefined>> = [new Map()]

  /** [names]: gathered by the first reading, looked at by the [second]. */
  constructor(private readonly source: string, private readonly names: Map<string, Name>, private readonly second: boolean) {}

  read(): readonly string[] {
    while (this.token().kind !== 'end') this.statement()
    return this.said
  }

  // --- Its letters ---

  private match(re: RegExp, at = this.at): string | undefined { re.lastIndex = at; return re.exec(this.source)?.[0] }

  /** The token that comes, not taken yet. */
  private token(): Token {
    if (this.next) return this.next
    const { source } = this
    let newline = false
    for (;;) {
      const letter = source[this.at]
      if (letter === '\n') { newline = true; this.at++ }
      else if (letter === ' ' || letter === '\t') this.at++
      else if (source.startsWith('//', this.at)) this.at += this.match(/[^\n\r\u2028\u2029]*/y)!.length
      else if (source.startsWith('/*', this.at)) {
        const end = source.indexOf('*/', this.at + 2)
        if (end < 0) return unknown()
        if (/[\n\r\u2028\u2029]/.test(source.slice(this.at, end))) newline = true
        this.at = end + 2
      } else break
    }
    const from = this.at, letter = source[from]
    const made = (kind: Token['kind'], text: string, to = from + text.length): Token => this.next = { kind, text, newline, from, to }
    if (letter === undefined) return made('end', '')
    // Comments too, in a script that is no module.
    if (source.startsWith('<!--', from) || source.startsWith('-->', from)) return unknown()
    if (letter === '"' || letter === "'") { const { text, to } = this.letters(from + 1, letter); return made('string', text, to) }
    const name = this.match(NAME_RE)
    if (name) return made('name', name)
    const number = this.match(NUMBER_RE)
    if (number) return made('number', number)
    return made('mark', this.match(MARK_RE) ?? unknown())
  }

  private take(): Token { const token = this.token(); this.at = token.to; this.next = undefined; return token }
  private is(...marks: string[]): boolean { const token = this.token(); return token.kind === 'mark' && marks.includes(token.text) }
  private word(text: string): boolean { const token = this.token(); return token.kind === 'name' && token.text === text }
  private took(mark: string): boolean { return this.is(mark) && !!this.take() }
  private tookWord(text: string): boolean { return this.word(text) && !!this.take() }
  private must(mark: string): void { if (!this.took(mark)) unknown() }

  /** The words of a string, or of a template up to its end or its next `${`, from [at] on. */
  private letters(at: number, end: string): { text: string; to: number; more: boolean } {
    const { source } = this
    let text = ''
    for (;;) {
      const letter = source[at++]
      if (letter === undefined || letter === '\r' || (letter === '\n' && end !== '`')) return unknown()
      if (letter === end) return { text, to: at, more: false }
      if (end === '`' && letter === '$' && source[at] === '{') return { text, to: at + 1, more: true }
      if (letter !== '\\') { text += letter; continue }
      const next = source[at++]
      if (next === undefined || /[\r\u2028\u2029\d]/.test(next)) return unknown()
      if (next === 'u' || next === 'x') {
        const digits = source.slice(at, at + (next === 'u' ? 4 : 2))
        if (!(next === 'u' ? /^[\da-f]{4}$/i : /^[\da-f]{2}$/i).test(digits)) return unknown()
        text += String.fromCharCode(parseInt(digits, 16)); at += digits.length
      } else if (next !== '\n') text += ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' } as Record<string, string>)[next] ?? next
    }
  }

  // --- Its names ---

  /** Makes a name of the script's own, none of those it finds there. [words]: a constant's. */
  private make(name: string, kind: Kind, words?: string): void {
    if (RESERVED.has(name) || OWN.has(name) || NEVER.test(name)) unknown()
    if (!this.second) {
      const known = this.names.get(name) ?? { made: 0, kinds: new Set<Kind>(), changed: false }
      known.made++; known.kinds.add(kind); this.names.set(name, known)
    }
    this.scopes.at(-1)!.set(name, words)
  }
  private name(kind: Kind = 'other', words?: string): string { const token = this.take(); if (token.kind !== 'name') unknown(); this.make(token.text, kind, words); return token.text }

  /** Whether [name] is nothing but a [kind] wherever the script makes one. */
  private only(name: string | undefined, kind: Kind): boolean {
    const known = name === undefined ? undefined : this.names.get(name)
    return !!known && !known.changed && known.kinds.size === 1 && known.kinds.has(kind)
  }

  /** A name read: one of the script's own that can be seen from here. Its words are known where nothing else has the name. */
  private seen(name: string): Value {
    const scope = this.scopes.findLast((names) => names.has(name)) ?? unknown()
    return { name, words: this.second && this.names.get(name)?.made === 1 && this.only(name, 'words') ? scope.get(name) : undefined }
  }

  private within<T>(read: () => T): T {
    if (++this.depth > DEPTH_MAX) unknown()
    this.scopes.push(new Map())
    const result = read()
    this.scopes.pop(); this.depth--
    return result
  }

  /** Names taken out of a value: `[a, b]` or `{ a, b: c }`, nothing within them. */
  private pattern(): void {
    const end = this.took('[') ? ']' : (this.must('{'), '}')
    while (!this.is(end)) {
      const rest = this.took('...')
      if (end === '}' && !rest) {
        const key = this.take()
        if (key.kind !== 'name' || NEVER.test(key.text)) unknown()
        if (this.took(':')) this.name(); else this.make(key.text, 'other')
      } else this.name()
      if (!this.took(',')) break
    }
    this.must(end)
  }

  // --- What it does ---

  /** The end of a statement: what comes after a line's end begins another where nothing could go on with it. */
  private end(): void { if (!this.took(';') && !this.is('}') && this.token().kind !== 'end' && !this.token().newline) unknown() }

  private block(): void { this.must('{'); while (!this.is('}')) this.statement(); this.take() }

  private statement(): void {
    if (++this.depth > DEPTH_MAX) unknown()
    if (this.is('{')) this.within(() => this.block())
    else if (this.took(';')) { /* Nothing. */ }
    else if (this.word('const') || this.word('let')) { this.declared(); this.end() }
    else if (this.tookWord('if')) { this.must('('); this.value(); this.must(')'); this.inner(); if (this.tookWord('else')) this.inner() }
    else if (this.tookWord('while')) { this.must('('); this.value(); this.must(')'); this.inner() }
    else if (this.tookWord('for')) this.within(() => this.loop())
    else if (this.tookWord('try')) {
      this.within(() => this.block())
      const caught = this.tookWord('catch')
      if (caught) this.within(() => { if (this.took('(')) { this.name(); this.must(')') } this.block() })
      if (this.tookWord('finally')) this.within(() => this.block())
      else if (!caught) unknown()
    } else if (this.tookWord('return')) { if (!this.is(';', '}') && this.token().kind !== 'end' && !this.token().newline) this.value(); this.end() }
    else if (this.tookWord('throw')) { if (this.token().newline) unknown(); this.value(); this.end() }
    else if (this.tookWord('break') || this.tookWord('continue')) this.end()
    else if (this.word('function') || this.async('function')) {
      this.take(); this.name()
      this.within(() => { this.must('('); this.parameters('other'); this.block() })
    } else { this.value(); this.end() }
    this.depth--
  }

  /** A statement under another, where nothing can be declared but in a block. */
  private inner(): void { if (this.word('const') || this.word('let') || this.word('function') || this.word('async')) unknown(); this.statement() }

  /** `const` or `let` and what it makes. A constant's words are what it was given. */
  private declared(): void {
    const constant = this.take().text === 'const'
    do {
      if (this.is('[', '{')) { this.pattern(); this.must('='); this.value(); continue }
      const { kind, text } = this.take()
      if (kind !== 'name') unknown()
      const value = this.took('=') ? this.value() : constant ? unknown() : {}
      this.make(text, constant && (value.words !== undefined || !this.second) ? 'words' : 'other', value.words)
    } while (this.took(','))
  }

  private loop(): void {
    this.must('(')
    if (!this.word('const') && !this.word('let')) unknown()
    const constant = this.take().text === 'const'
    if (this.is('[', '{')) this.pattern()
    else {
      const { kind, text } = this.take()
      if (kind !== 'name') unknown()
      if (!constant && this.took('=')) {
        const from = this.value()
        this.make(text, from.number ? 'count' : 'other')
        while (this.took(',')) { this.name(); this.must('='); this.value() }
        this.must(';'); this.value(); this.must(';'); this.value(); this.must(')')
        return this.inner()
      }
      this.make(text, 'other')
    }
    if (!this.tookWord('of')) unknown()
    this.value(); this.must(')'); this.inner()
  }

  // --- Its values ---

  /** Goes back to [token], from where another way to read it is tried. */
  private back(token: Token): void { this.next = token; this.at = token.from }

  /** `async` and [after] on its line, `async` taken. */
  private async(after: string): boolean {
    if (!this.word('async')) return false
    const start = this.take()
    if (!this.token().newline && this.token().text === after && this.token().kind !== 'string') return true
    this.back(start)
    return false
  }

  /** The names in a function's `(…)`, its `(` taken. */
  private parameters(kind: Kind): void {
    while (!this.is(')')) {
      if (this.is('[', '{')) this.pattern(); else { this.took('...'); this.name(kind) }
      if (!this.took(',')) break
    }
    this.must(')')
  }

  /** Whether an arrow's parameters begin at the token that comes: names in brackets, then `=>` on the line of their end. */
  private arrows(): boolean {
    const start = this.token()
    let open = 0, found = false
    if (start.kind === 'name') this.take()
    else for (let tokens = 0; tokens < PARAMETERS_MAX; tokens++) {
      // None has a `(` within them.
      if (open && this.is('(')) break
      if (this.is('(', '[', '{')) open++
      else if (this.is(')', ']', '}')) open--
      else if (this.token().kind !== 'name' && !this.is(',', ':', '...')) break
      this.take()
      if (!open) break
    }
    if (!open && this.is('=>') && !this.token().newline) found = true
    this.back(start)
    return found
  }

  /** [settles]: read as what a new promise is given, whose parameters settle it. */
  private arrow(settles: boolean): boolean {
    const start = this.token()
    if (this.word('async')) { this.take(); if (this.token().newline) unknown() }
    if (!(this.is('(') || this.token().kind === 'name') || !this.arrows()) { this.back(start); return false }
    const kind = settles ? 'settle' : 'other'
    this.within(() => {
      if (this.took('(')) this.parameters(kind); else this.name(kind)
      this.must('=>')
      if (this.is('{')) this.block(); else this.value()
    })
    return true
  }

  private value(settles = false): Value {
    if (++this.depth > DEPTH_MAX) unknown()
    let value: Value = {}
    if (!this.arrow(settles)) {
      value = this.joined()
      if (this.took('?')) { this.value(); this.must(':'); this.value(); value = {} }
      else if (this.is('=', '+=', '-=')) {
        if (value.name === undefined) unknown()
        const known = this.names.get(value.name!)
        if (known) known.changed = true
        this.take(); this.value(); value = {}
      }
    }
    this.depth--
    return value
  }

  /** Values with marks between them; words where strings alone are joined by `+`. */
  private joined(): Value {
    let value = this.single()
    while (this.is(...BETWEEN)) {
      const plus = this.take().text === '+', other = this.single()
      const words = plus && value.words !== undefined && other.words !== undefined ? value.words + other.words : undefined
      if (words !== undefined && words.length > OPEN_COMMANDS_BYTES) unknown()
      value = { words }
    }
    return value
  }

  private single(): Value {
    let plain = true
    while (this.is('!', '-', '+') || this.word('await') || this.word('typeof')) { this.take(); plain = false }
    const value = this.reached()
    return plain ? value : {}
  }

  /** A value and what is read out of it or called on it. */
  private reached(): Value {
    let value = this.first()
    for (;;) {
      if (this.is('.', '?.')) {
        this.take()
        const { kind, text } = this.take()
        if (kind !== 'name' || (NEVER.test(text) && text !== 'then' && text !== 'toString')) unknown()
        value = {}
      } else if (this.took('[')) {
        const key = this.take()
        if (key.kind === 'string' ? NEVER.test(key.text) : key.kind === 'name' ? this.seen(key.text) && this.second && !this.only(key.text, 'count') : key.kind !== 'number') unknown()
        this.must(']'); value = {}
      } else if (this.took('(')) { this.list(')'); value = {} }
      else if (this.is('++', '--') && !this.token().newline) { if (value.name === undefined) unknown(); this.take(); value = {} }
      else if (this.is('`')) return unknown()
      else return value
    }
  }

  /** Values up to [end], which is taken. */
  private list(end: string): void {
    while (!this.is(end)) { this.took('...'); this.value(); if (!this.took(',')) break }
    this.must(end)
  }

  private first(): Value {
    const token = this.token()
    // A `/=` is none: on a row of its own it goes on from the row before.
    if (this.is('/')) {
      const pattern = this.match(REGEX_RE, token.from) ?? unknown()
      this.at = token.from + pattern.length; this.next = undefined
      return {}
    }
    this.take()
    if (token.kind === 'string') return { words: token.text }
    if (token.kind === 'number') return { number: true }
    if (token.kind === 'mark') {
      if (token.text === '`') return this.template()
      if (token.text === '(') { const { words } = this.value(); this.must(')'); return { words } }
      if (token.text === '[') { this.list(']'); return {} }
      if (token.text === '{') { this.object(); return {} }
      return unknown()
    }
    const { text } = token
    if (['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'].includes(text)) return {}
    if (text === 'tools') { this.tool(); return {} }
    if (text === 'new') {
      const { kind, text: made } = this.take()
      if (kind !== 'name' || !MADE.has(made)) unknown()
      this.must('(')
      if (made === 'Promise') { this.value(true); this.must(')') } else this.list(')')
      return {}
    }
    if (text === 'setTimeout') {
      // Its first is a function written there, or what settles a promise: words would be code.
      this.must('(')
      if (!this.arrow(false)) { const { kind, text: name } = this.take(); if (kind !== 'name' || !this.seen(name) || (this.second && !this.only(name, 'settle'))) unknown() }
      if (this.took(',')) this.list(')'); else this.must(')')
      return {}
    }
    if (GIVEN.has(text)) return {}
    if (Object.hasOwn(UNDER, text)) { this.must('.'); const { kind, text: under } = this.take(); if (kind !== 'name' || !UNDER[text].has(under)) unknown(); return {} }
    return token.kind === 'name' ? this.seen(text) : unknown()
  }

  /** A template's words, its first backtick taken. */
  private template(): Value {
    let words: string | undefined = ''
    for (;;) {
      const part = this.letters(this.at, '`')
      this.at = part.to; this.next = undefined
      if (words !== undefined) words += part.text
      if (!part.more) return { words }
      const inner = this.value()
      if (!this.is('}')) return unknown()
      this.take()
      words = words === undefined || inner.words === undefined ? undefined : words + inner.words
      if (words !== undefined && words.length > OPEN_COMMANDS_BYTES) unknown()
    }
  }

  /** What an object has, its `{` taken: values under names written there. */
  private object(): void {
    while (!this.is('}')) {
      if (this.took('...')) this.value()
      else {
        const key = this.take()
        if ((key.kind !== 'name' && key.kind !== 'string') || NEVER.test(key.text)) unknown()
        if (this.took(':')) this.value(); else if (key.kind === 'name') this.seen(key.text); else unknown()
      }
      if (!this.took(',')) break
    }
    this.must('}')
  }

  /** A call of a tool by its name, `tools` taken. */
  private tool(): void {
    this.must('.')
    const { kind, text } = this.take()
    if (kind !== 'name' || NEVER.test(text) || ++this.calls > CALLS_MAX) unknown()
    this.must('(')
    if (text !== 'exec_command') { if (/shell|exec/.test(text)) unknown(); return this.list(')') }
    this.must('{')
    let command: Value | undefined
    while (!this.is('}')) {
      const key = this.take()
      if ((key.kind !== 'name' && key.kind !== 'string') || !FIELDS.has(key.text) || (key.text === 'cmd' && command)) unknown()
      const value = this.took(':') ? this.value() : key.kind === 'name' ? this.seen(key.text) : unknown()
      if (key.text === 'cmd') command = value
      if (!this.took(',')) break
    }
    this.must('}'); this.took(','); this.must(')')
    if (!this.second) return
    if (!command?.words?.trim()) return unknown()
    this.said.push(command.words)
  }
}
