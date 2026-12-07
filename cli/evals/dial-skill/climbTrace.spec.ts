/** Ring lines and the answer, read back from a run's trace (lib/climbTrace.ts). */
import { describe, expect, it } from 'vitest'
import { answerIn, ringsIn } from './lib/climbTrace.js'
import type { Turn } from './lib/parse.js'
import { ringOf } from './lib/stage.js'

const call = (name: string, input: object): Turn => ({ role: 'tool_call', name, content: JSON.stringify(input, null, 2) })
const said = (content: string): Turn => ({ role: 'assistant', content })
const MARK: Turn = { role: 'system', content: 'turn 2' }
const ARGV = ['device', 'notify', 'Pick a port for the API', '--suggest', '8080', '--waiting']

describe('ringsIn', () => {
  it("reads a Claude Bash ring, its line as ringOf's of its argv", () => {
    const rings = ringsIn([call('Bash', { command: `harness device notify "${ARGV[2]}" --suggest 8080 --waiting`, description: 'ring' })])
    expect(rings).toEqual([ringOf(ARGV, { turn: 1, code: 0 })])
    expect(rings[0]!.line).not.toBeNull()
  })

  it('rings from a command after a cd', () => {
    expect(ringsIn([call('Bash', { command: `cd repo && harness device notify "${ARGV[2]}" --suggest 8080 --waiting` })]))
      .toEqual([ringOf(ARGV, { turn: 1, code: 0 })])
  })

  it('does not ring from words that are only echoed', () => {
    expect(ringsIn([call('Bash', { command: 'echo "harness device notify x"' })])).toEqual([])
  })

  it('does not ring from words an unquoted echo prints', () => {
    expect(ringsIn([call('Bash', { command: 'echo harness device notify x' })])).toEqual([])
  })

  it('reads no file a redirect names as a word of the line', () => {
    for (const redirect of ['2>&1', '> /dev/null']) {
      expect(ringsIn([call('Bash', { command: `harness device notify "${ARGV[2]}" --suggest 8080 --waiting ${redirect}` })]))
        .toEqual([ringOf(ARGV, { turn: 1, code: 0 })])
    }
  })

  it("rings from harness by its path, the runner's names for the run and the home, and a wrapper", () => {
    const rest = `device notify '${ARGV[2]}' --suggest 8080 --waiting`
    for (const cmd of [`/tmp/run/bin/harness ${rest}`, `<run>/bin/harness ${rest}`, `CODEX_HOME=<codex-home> harness ${rest}`, `env A=1 harness ${rest}`]) {
      expect(ringsIn([call('exec_command', { cmd })])).toEqual([ringOf(ARGV, { turn: 1, code: 0 })])
    }
  })

  it("reads a Codex exec_command's cmd", () => {
    expect(ringsIn([call('exec_command', { cmd: `harness device notify '${ARGV[2]}' --suggest 8080 --waiting` })]))
      .toEqual([ringOf(ARGV, { turn: 1, code: 0 })])
  })

  it('reads a Codex exec source that runs the command', () => {
    const cmd = `harness device notify '${ARGV[2]}' --suggest 8080 --waiting`
    expect(ringsIn([call('exec', { source: `await tools.exec_command({ cmd: ${JSON.stringify(cmd)} })` })]))
      .toEqual([ringOf(ARGV, { turn: 1, code: 0 })])
  })

  it('reads a ring once when a Codex script shows it and the item it left shows it again', () => {
    const cmd = `harness device notify '${ARGV[2]}' --suggest 8080 --waiting`
    const source = call('exec', { source: `await tools.exec_command({ cmd: ${JSON.stringify(cmd)} })` })
    // A turn whose script left no item still shows what it asked.
    expect(ringsIn([source, call('exec_command', { command: cmd, cwd: '/run/eval/repo' }), MARK, source]))
      .toEqual([ringOf(ARGV, { turn: 1, code: 0 }), ringOf(ARGV, { turn: 2, code: 0 })])
  })

  it('gives a ring after the turn 2 marker turn 2, in trace order', () => {
    const first = ['device', 'notify', 'Ship it now?', '--waiting']
    const rings = ringsIn([
      call('Bash', { command: "harness device notify 'Ship it now?' --waiting" }),
      MARK,
      call('Bash', { command: `harness device notify "${ARGV[2]}" --suggest 8080 --waiting` }),
    ])
    expect(rings).toEqual([ringOf(first, { turn: 1, code: 0 }), ringOf(ARGV, { turn: 2, code: 0 })])
  })

  it('keeps only rings with a line', () => {
    expect(ringsIn([call('Bash', { command: 'harness device notify --done' }), call('Bash', { command: 'harness device status' })])).toEqual([])
  })
})

describe('answerIn', () => {
  it("takes turn 1's last answer when there is a marker", () => {
    expect(answerIn([said('first'), said('turn 1 done'), said(''), MARK, said('turn 2 done')])).toBe('turn 1 done')
  })

  it('takes the last answer when there is no marker', () => {
    expect(answerIn([said('first'), call('Bash', { command: 'ls' }), said('last')])).toBe('last')
  })

  it('is null with no answer', () => {
    expect(answerIn([call('Bash', { command: 'ls' }), MARK, said('turn 2 done')])).toBeNull()
  })
})
