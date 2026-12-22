import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { diedCases, doneCases, Ledger, usedExecs, type ExecLine } from './lib/codexLedger.js'
import { supersede } from './lib/flow-rows.js'

const AT = '2026-11-30T10:00:00.000Z'
const PROBE: ExecLine = { kind: 'probe', case: null, rep: null, turn: 1, condition: 'crowd', at: AT }
const execLine = (id: string, rep = 0, turn: 1 | 2 = 1): ExecLine => ({ kind: 'case', case: id, rep, turn, condition: 'crowd', at: AT })
/** A line of a run once more after a rejected login (run-eval.mjs). */
const retryLine = (id: string, rep = 0, turn: 1 | 2 = 1): ExecLine => ({ ...execLine(id, rep, turn), login_retry: true })
const text = (...lines: ExecLine[]) => lines.map((line) => `${JSON.stringify(line)}\n`).join('')
const row = (prompt_id: string, rep = 0) => ({ prompt_id, rep, meta: { scenario: 'vpn-host' } })
/** A row as lib/flow-rows.ts leaves it: the last of errors.jsonl then. */
const superseded = (prompt_id: string, rep = 0) => supersede([row(prompt_id, rep)], [], 'vpn-host').errors[0]!
/** An error row of a failure_class, as the runner writes one when a case's run ends in it. */
const failed = (failure_class: string, prompt_id: string, rep = 0) => ({ ...row(prompt_id, rep), failure_class })

const dirs: string[] = []
/** What a test started as a process of its own. It ends with the test, however that comes. */
const children: ChildProcess[] = []
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL')
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** The texts of two variants' files. */
const texts = (...files: string[]) => files.map((file) => existsSync(file) ? readFileSync(file, 'utf8') : '')

/** A ledger on a real file, as the runner's is, what the file holds, and another variant's file, with `used` runs. */
function onFile(used: number, cap: number) {
  const dir = mkdtempSync(join(tmpdir(), 'exec-ledger-'))
  dirs.push(dir)
  const [file, other] = [join(dir, 'execs.jsonl'), join(dir, 'other.jsonl')]
  writeFileSync(other, text(...Array<ExecLine>(used).fill(PROBE)))
  const open = (append = (line: string) => appendFileSync(file, line)) => new Ledger(() => texts(file, other), cap, append)
  return { dir, file, other, open, ledger: open(), held: () => texts(file)[0]! }
}

describe('Ledger', () => {
  it('takes the line before it answers', () => {
    const { ledger, held } = onFile(0, 22)
    ledger.take(PROBE)
    expect(held()).toBe('{"kind":"probe","case":null,"rep":null,"turn":1,"condition":"crowd","at":"2026-11-30T10:00:00.000Z"}\n')
    expect(ledger.used).toBe(1)
    ledger.take({ ...execLine('vpn-host.codex.crowd', 1, 2), stub: true })
    expect(held().split('\n')[1]).toBe('{"kind":"case","case":"vpn-host.codex.crowd","rep":1,"turn":2,"condition":"crowd","at":"2026-11-30T10:00:00.000Z","stub":true}')
    expect(ledger.used).toBe(2)
    // What the next pass starts from is what this one counted.
    expect(usedExecs([held()])).toBe(2)
  })

  it('lets a case start only when its turns all fit', () => {
    const at20 = onFile(20, 22).ledger
    expect([at20.mayStart(1), at20.mayStart(2), at20.mayStart(3)]).toEqual([true, true, false])
    const at21 = onFile(21, 22).ledger
    expect([at21.mayStart(1), at21.mayStart(2)]).toEqual([true, false])
    expect(onFile(22, 22).ledger.mayStart(1)).toBe(false)
    expect(onFile(23, 22).ledger.mayStart(1)).toBe(false)
  })

  it('weighs a case against what the pass itself has taken', () => {
    const { ledger } = onFile(20, 22)
    ledger.take(execLine('vpn-host.codex.crowd'))
    expect([ledger.mayStart(1), ledger.mayStart(2)]).toEqual([true, false])
    ledger.take(execLine('vpn-host.codex.crowd', 0, 2))
    expect(ledger.mayStart(1)).toBe(false)
  })

  it('throws when the line cannot be written, so no Codex starts uncounted', () => {
    const { open, file } = onFile(0, 22)
    const ledger = open(() => { throw new Error('ENOSPC') })
    expect(() => ledger.take(PROBE)).toThrow('ENOSPC')
    expect(ledger.used).toBe(0)
    // What is there in part counts as one.
    expect(() => open((line) => {
      appendFileSync(file, line.slice(0, 20))
      throw new Error('ENOSPC')
    }).take(PROBE)).toThrow('ENOSPC')
    expect(ledger.used).toBe(1)
  })

  it('a line that was written in part stands apart from the next, so both are counted and the next is read', () => {
    const { open, file, held } = onFile(0, 22)
    const torn = (line: string) => {
      appendFileSync(file, line.slice(0, 20))
      throw new Error('ENOSPC')
    }
    for (const id of ['a.codex', 'b.codex']) expect(() => open(torn).take(execLine(id))).toThrow('ENOSPC')
    // Another runner's ledger, or this one's: what is in the file tells.
    const ledger = open()
    for (const id of ['c.codex', 'd.codex']) ledger.take(execLine(id))
    expect([usedExecs([held()]), ledger.used]).toEqual([4, 4])
    expect(diedCases(held(), [], [])).toEqual([{ id: 'c.codex', rep: 0 }, { id: 'd.codex', rep: 0 }])
    // Nothing is put between two whole ones.
    expect(held().endsWith(text(execLine('c.codex'), execLine('d.codex')))).toBe(true)
  })

  it('takes no line past the cap, whatever its caller asked', () => {
    const { ledger, held } = onFile(22, 22)
    expect(() => ledger.take(PROBE)).toThrow(/cap/)
    expect(held()).toBe('')
    expect(ledger.used).toBe(22)
  })

  it('counts what another runner has written since, in any variant', () => {
    const { ledger, other, file } = onFile(20, 22)
    expect(ledger.mayStart(2)).toBe(true)
    appendFileSync(other, text(PROBE))
    expect([ledger.used, ledger.mayStart(2), ledger.mayStart(1)]).toEqual([21, false, true])
    appendFileSync(file, text(PROBE))
    expect([ledger.used, ledger.mayStart(1)]).toEqual([22, false])
    expect(() => ledger.take(execLine('a.codex'))).toThrow(/cap/)
  })

  it('keeps room beyond the cap for a run once more after a rejected login: a tenth of the cap, rounded up, and two at least', () => {
    expect([1, 3, 20, 21, 50, 101].map((cap) => onFile(0, cap).ledger.room)).toEqual([2, 2, 2, 3, 5, 11])
  })

  it('counts a run once more after a rejected login in that room alone, and no other run there', () => {
    const { ledger, held } = onFile(20, 20)
    expect([ledger.mayStart(1), ledger.mayStart(2, true), ledger.mayStart(3, true)]).toEqual([false, true, false])
    expect(() => ledger.take(execLine('a.codex'))).toThrow(/cap/)
    ledger.take(retryLine('a.codex'))
    ledger.take(retryLine('a.codex', 0, 2))
    expect([ledger.used, ledger.retried, ledger.mayStart(1, true)]).toEqual([20, 2, false])
    expect(() => ledger.take(retryLine('b.codex'))).toThrow('exec cap: no Codex run is left')
    // Each line says which it is, so the next pass counts the same.
    expect([held(), usedExecs([held()])]).toEqual([text(retryLine('a.codex'), retryLine('a.codex', 0, 2)), 0])
  })

  it('a run once more takes nothing of what the cap holds for the cases still to run', () => {
    const { ledger } = onFile(20, 22)
    ledger.take(retryLine('a.codex'))
    ledger.take(retryLine('a.codex', 0, 2))
    expect([ledger.used, ledger.retried, ledger.mayStart(2)]).toEqual([20, 2, true])
  })

  it('throws where another runner took the last run as this one did, and its line stays: that is what each of them counts', () => {
    const { open, file, other, held } = onFile(21, 22)
    const ledger = open((line) => {
      appendFileSync(other, text(PROBE))
      appendFileSync(file, line)
    })
    expect(() => ledger.take(execLine('a.codex'))).toThrow('exec cap: no Codex run is left')
    expect([held(), ledger.used]).toEqual([text(execLine('a.codex')), 23])
    expect(open().mayStart(1)).toBe(false)
  })

  it('two runners never pass the cap together', async () => {
    const cap = 200
    const { dir, file, other } = onFile(0, cap)
    writeFileSync(join(dir, 'runner.mts'), `
import { appendFileSync, existsSync, readFileSync, writeSync } from 'node:fs'
const { Ledger } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'lib', 'codexLedger.ts')).href)})
const [, , own, ...all] = process.argv
const read = () => all.map((file) => existsSync(file) ? readFileSync(file, 'utf8') : '')
const ledger = new Ledger(read, ${cap}, (line) => appendFileSync(own, line))
writeSync(1, 'up\\n')
// It ends with the test's word, and with the test.
readFileSync(0)
let started = 0
try {
  for (;; started++) ledger.take({ kind: 'case', case: 'a.codex', rep: 0, turn: 1, condition: 'crowd', at: '' })
} catch (error) {
  console.log(JSON.stringify([started, error.message]))
}
`)
    const own = [file, other]
    const runners = own.map((mine) => {
      const child = spawn(process.execPath, ['--import', 'tsx', join(dir, 'runner.mts'), mine, ...own], {
        cwd: join(import.meta.dirname, '..', '..'), stdio: ['pipe', 'pipe', 'inherit'], timeout: 20_000, env: { PATH: '/usr/bin:/bin', TMPDIR: dir },
      })
      children.push(child)
      let said = ''
      child.stdout!.setEncoding('utf8').on('data', (chunk: string) => { said += chunk })
      return { child, up: once(child.stdout!, 'data'), said: once(child, 'close').then(() => said.replace('up\n', '')) }
    })
    // Both wait at their pipes by then, and go on together.
    await Promise.all(runners.map(({ up }) => up))
    for (const { child } of runners) child.stdin!.end()
    const ended = (await Promise.all(runners.map((runner) => runner.said))).map((said) => JSON.parse(said) as [number, string])
    const started = ended.reduce((all, [count]) => all + count, 0)
    expect(started).toBeLessThanOrEqual(cap)
    // The last run may be one that both gave up.
    expect(started).toBeGreaterThanOrEqual(cap - 1)
    for (const [, why] of ended) expect(why).toBe('exec cap: no Codex run is left')
  })
})

describe('usedExecs', () => {
  it('counts a torn or unreadable line as one exec', () => {
    expect(usedExecs([text(PROBE, execLine('a.codex')) + '{"kind":"case","ca'])).toBe(3)
    expect(usedExecs(['{"kind":"case","ca\n' + text(PROBE)])).toBe(2)
    expect(usedExecs(['not json\n', '\0\0\0\0', 'null\n[]\n'])).toBe(4)
  })

  it('counts every variant\'s lines', () => {
    expect(usedExecs([text(PROBE, execLine('a.codex')), '', text(execLine('b.codex'), execLine('b.codex', 0, 2), execLine('c.codex'))])).toBe(5)
  })

  it('counts no line of a run once more after a rejected login: that one is in the room beyond the cap', () => {
    expect(usedExecs([text(PROBE, execLine('a.codex'), retryLine('a.codex'), retryLine('a.codex', 0, 2))])).toBe(2)
  })

  it('counts nothing where nothing was written', () => {
    expect(usedExecs([])).toBe(0)
    expect(usedExecs(['', '\n', '\n\n'])).toBe(0)
  })
})

describe('doneCases', () => {
  it('a row or an error row is done', () => {
    expect([...doneCases([row('a.codex.crowd')], [row('b.codex.crowd', 1)], false)].sort()).toEqual(['a.codex.crowd\x000', 'b.codex.crowd\x001'])
  })

  it('--rerun-failed runs those with an error row and no row', () => {
    const rows = [row('a.codex.crowd'), row('b.codex.crowd')]
    const errors = [row('b.codex.crowd'), row('c.codex.crowd'), row('a.codex.crowd', 1)]
    expect([...doneCases(rows, errors, true)].sort()).toEqual(['a.codex.crowd\x000', 'b.codex.crowd\x000'])
  })

  it('a case whose row was superseded runs again, until it has another row or error row', () => {
    const gone = superseded('a.codex.crowd')
    for (const rerunFailed of [false, true]) {
      expect([...doneCases([], [gone], rerunFailed)]).toEqual([])
      expect([...doneCases([row('a.codex.crowd')], [gone], rerunFailed)]).toEqual(['a.codex.crowd\x000'])
      expect([...doneCases([], [gone, superseded('a.codex.crowd', 1), row('b.codex.crowd')], rerunFailed)]).toEqual(rerunFailed ? [] : ['b.codex.crowd\x000'])
    }
    expect([...doneCases([], [gone, row('a.codex.crowd')], false)], 'the run after it failed').toEqual(['a.codex.crowd\x000'])
    expect([...doneCases([], [gone, row('a.codex.crowd')], true)]).toEqual([])
    expect([...doneCases([], [row('a.codex.crowd'), gone], false)], 'the run before it failed').toEqual([])
    expect([...doneCases([], [gone, row('a.codex.crowd'), gone], false)]).toEqual([])
  })

  it('a case cut by another Codex runs again, until it has another row or error row', () => {
    const cut = failed('other_codex', 'a.codex.crowd')
    for (const rerunFailed of [false, true]) {
      expect([...doneCases([], [cut], rerunFailed)]).toEqual([])
      expect([...doneCases([row('a.codex.crowd')], [cut], rerunFailed)]).toEqual(['a.codex.crowd\x000'])
    }
    expect([...doneCases([], [cut, failed('timeout', 'a.codex.crowd')], false)], 'the run after it failed').toEqual(['a.codex.crowd\x000'])
    expect([...doneCases([], [failed('timeout', 'a.codex.crowd'), cut], false)], 'the run before it failed').toEqual([])
  })

  // A rejected login is the login's, not the case's: another Codex on it may have refreshed it (run-eval.mjs).
  it('a case whose login was rejected runs again, until it has another row or error row', () => {
    const rejected = failed('login_rejected', 'a.codex.crowd')
    for (const rerunFailed of [false, true]) {
      expect([...doneCases([], [rejected], rerunFailed)]).toEqual([])
      expect([...doneCases([row('a.codex.crowd')], [rejected], rerunFailed)]).toEqual(['a.codex.crowd\x000'])
    }
    expect([...doneCases([], [rejected, failed('timeout', 'a.codex.crowd')], false)], 'the run after it failed').toEqual(['a.codex.crowd\x000'])
  })

  // A new .auth-* beside the shared login is the login's, not the case's: its pass paused there (lib/codexExec.ts).
  it('a case whose run met a new .auth-* beside the login runs again, until it has another row or error row', () => {
    const temp = failed('auth_temp', 'a.codex.crowd')
    for (const rerunFailed of [false, true]) {
      expect([...doneCases([], [temp], rerunFailed)]).toEqual([])
      expect([...doneCases([row('a.codex.crowd')], [temp], rerunFailed)]).toEqual(['a.codex.crowd\x000'])
    }
    expect([...doneCases([], [temp, failed('timeout', 'a.codex.crowd')], false)], 'the run after it failed').toEqual(['a.codex.crowd\x000'])
  })

  it('a case that failed otherwise stays done', () => {
    expect([...doneCases([], [failed('timeout', 'a.codex.crowd')], false)]).toEqual(['a.codex.crowd\x000'])
    expect([...doneCases([], [failed('timeout', 'a.codex.crowd')], true)]).toEqual([])
  })

  it('a row that names no case is no case', () => {
    expect([...doneCases([{}, { prompt_id: 'a.codex' }, { rep: 0 }], [{}], false)]).toEqual([])
  })
})

describe('diedCases', () => {
  it('a case with exec lines and neither row is died, a probe\'s line never', () => {
    const execs = text(PROBE, execLine('a.codex.crowd'), execLine('a.codex.crowd', 0, 2), execLine('b.codex.crowd'), execLine('c.codex.crowd'))
    expect(diedCases(execs, [row('a.codex.crowd')], [row('b.codex.crowd')])).toEqual([{ id: 'c.codex.crowd', rep: 0 }])
    expect(diedCases(text(PROBE), [], [])).toEqual([])
  })

  it('names a case once, however many of its turns ran, and each rep apart', () => {
    const execs = text(execLine('a.codex.crowd'), execLine('a.codex.crowd', 0, 2), execLine('a.codex.crowd', 1))
    expect(diedCases(execs, [], [])).toEqual([{ id: 'a.codex.crowd', rep: 0 }, { id: 'a.codex.crowd', rep: 1 }])
    expect(diedCases(execs, [row('a.codex.crowd', 0)], [])).toEqual([{ id: 'a.codex.crowd', rep: 1 }])
    expect(diedCases(`{"kind":"case","ca\n${text(execLine('a.codex.crowd', 0, 2))}`, [], []), 'the first line is torn').toEqual([{ id: 'a.codex.crowd', rep: 0 }])
  })

  it('a case that died in a rerun of its failures has an error row already', () => {
    expect(diedCases(text(execLine('a.codex.crowd'), execLine('a.codex.crowd')), [], [row('a.codex.crowd')])).toEqual([])
  })

  it('a case whose row was superseded is none that died: its row tells how that run ended', () => {
    const gone = superseded('a.codex.crowd')
    const twoTurns = text(execLine('a.codex.crowd'), execLine('a.codex.crowd', 0, 2))
    for (const execs of [text(execLine('a.codex.crowd')), twoTurns, text(execLine('a.codex.crowd', 0, 2))]) expect(diedCases(execs, [], [gone])).toEqual([])
    // Each of these runs has its row, whichever was superseded.
    expect(diedCases(twoTurns + twoTurns, [], [gone, gone])).toEqual([])
    expect(diedCases(twoTurns + twoTurns, [], [row('a.codex.crowd'), gone])).toEqual([])
    expect(diedCases(twoTurns + twoTurns, [row('a.codex.crowd')], [gone])).toEqual([])
  })

  it('a runner that died in the run after a superseded one is told, once: nothing is run again by itself', () => {
    const gone = superseded('a.codex.crowd')
    const twoTurns = text(execLine('a.codex.crowd'), execLine('a.codex.crowd', 0, 2))
    const died = [{ id: 'a.codex.crowd', rep: 0 }]
    for (const again of [text(execLine('a.codex.crowd')), twoTurns]) {
      expect(diedCases(twoTurns + again, [], [gone])).toEqual(died)
      expect(diedCases(twoTurns + twoTurns + again, [], [gone, gone])).toEqual(died)
      expect(diedCases(twoTurns + twoTurns + again, [], [row('a.codex.crowd'), gone])).toEqual(died)
      // Its own error row, once it has one.
      expect(diedCases(twoTurns + again, [], [gone, row('a.codex.crowd')])).toEqual([])
    }
    expect(diedCases(twoTurns + text(execLine('a.codex.crowd', 1)), [], [gone]), 'another rep').toEqual([{ id: 'a.codex.crowd', rep: 1 }])
  })

  it('a case cut by another Codex is none that died: its error row tells how that run ended', () => {
    const cut = failed('other_codex', 'a.codex.crowd')
    const twoTurns = text(execLine('a.codex.crowd'), execLine('a.codex.crowd', 0, 2))
    for (const execs of ['', text(execLine('a.codex.crowd')), twoTurns]) expect(diedCases(execs, [], [cut])).toEqual([])
    // Its runner died in the run after it: told once, as after a superseded one.
    expect(diedCases(twoTurns + text(execLine('a.codex.crowd')), [], [cut])).toEqual([{ id: 'a.codex.crowd', rep: 0 }])
  })

  it('a runner that died in the run after a rejected login is told: the case runs once more after one', () => {
    const rejected = failed('login_rejected', 'a.codex.crowd')
    expect(diedCases(text(execLine('a.codex.crowd')), [], [rejected])).toEqual([])
    expect(diedCases(text(execLine('a.codex.crowd'), execLine('a.codex.crowd')), [], [rejected])).toEqual([{ id: 'a.codex.crowd', rep: 0 }])
  })

  it('an error row of a run that never started tells no run: a runner that died in the run after it is told', () => {
    const before = { ...failed('other_codex', 'a.codex.crowd'), unstarted: true }
    expect(diedCases('', [], [before])).toEqual([])
    expect(diedCases(text(execLine('a.codex.crowd')), [], [before])).toEqual([{ id: 'a.codex.crowd', rep: 0 }])
    expect(diedCases(text(execLine('a.codex.crowd')), [], [before, failed('other_codex', 'a.codex.crowd')]), 'cut as it ran').toEqual([])
  })

  it('reads past lines that name no case: torn, not JSON, not a line of the ledger', () => {
    const odd = ['{"kind":"case","case":"torn.co', 'null', '[]', '7', '""', '{}', '{"kind":"case","case":null,"rep":0}',
      '{"kind":"case","case":7,"rep":0}', '{"kind":"case","case":"a.codex","rep":"0"}', '{"kind":"case","case":"a.codex"}',
      '{"kind":"probe","case":"a.codex","rep":0}'].join('\n')
    expect(diedCases(`${odd}\n${text(execLine('b.codex'))}{"kind":"case","case":"c.codex","re`, [], [])).toEqual([{ id: 'b.codex', rep: 0 }])
  })
})
