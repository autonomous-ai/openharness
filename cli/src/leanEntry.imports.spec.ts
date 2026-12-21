/**
 * The lean entries refuse a start before the CLI loads. What they import statically runs before that refusal, and
 * anything it holds open (a timer, a handle) would keep a refused start from ending by itself (#5775, #5784). So each
 * lean entry's static imports are held to the list below; a new one is a reviewed change to this list.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import typescript from 'typescript'
import { describe, expect, it } from 'vitest'

// Read through the alias, the package's proxy runs once rather than at every read (architecture.failureLogs.spec.ts).
import ts = typescript

const SRC = __dirname

/** The module specifiers `code` loads at its start, in order: type-only imports load nothing and are left out. */
const staticImports = (file: string, code: string): string[] =>
  ts.createSourceFile(file, code, ts.ScriptTarget.Latest).statements.flatMap((statement) => {
    if (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly
      && ts.isStringLiteral(statement.moduleSpecifier)) return [statement.moduleSpecifier.text]
    if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && statement.moduleSpecifier
      && ts.isStringLiteral(statement.moduleSpecifier)) return [statement.moduleSpecifier.text]
    return []
  })

function heldTo(file: string, expected: readonly string[], code: string): void {
  const actual = staticImports(file, code)
  const added = actual.filter((specifier) => !expected.includes(specifier))
  if (added.length > 0) {
    throw new Error(added.map((specifier) => `${file} loads ${specifier} statically: it runs before the start's refusal `
      + 'and could hold a refused start open (#5775, #5784). Import it after the refusal with import(), or change this '
      + 'list in a reviewed pull request.').join('\n'))
  }
  if (actual.join('\n') !== expected.join('\n')) {
    throw new Error(`${file} loads ${JSON.stringify(actual)} statically, not ${JSON.stringify(expected)}: change this list `
      + 'in a reviewed pull request.')
  }
}

const LEAN = ['./lib/connectWait.js', 'node:url', './config/localPath.js'] as const
const LEAN_CORE = ['./lib/connectWait.js', './harnessd/protocol.js', './config/localPath.js'] as const

describe('the lean entries load only their listed imports before the refusal', () => {
  it('names an import the list does not have', () => {
    const source = readFileSync(join(SRC, 'leanEntry.ts'), 'utf8')
    expect(() => heldTo('leanEntry.ts', LEAN, `${source}\nimport './extra.js'\n`)).toThrow('./extra.js')
  })

  it.each([
    ['leanEntry.ts', LEAN],
    ['leanCoreEntry.ts', LEAN_CORE],
  ] as const)('%s loads only its list', (file, expected) => {
    expect(() => heldTo(file, expected, readFileSync(join(SRC, file), 'utf8'))).not.toThrow()
  })
})
