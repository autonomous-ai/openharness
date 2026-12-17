/**
 * The wait lines Claude Code's binary raises (#5640, plan Task 9). The excerpts are real slices of the printable runs
 * of the 2.1.351 `claude` binary, each `<offset> <text>`, so the rules are pinned on the strings as the binary glues
 * them. The glued and prose cases below are cut from the same runs.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { claudeBinarySources, claudeWaitLines, printableRuns } from './claudeWaitLines.js'

const EXCERPTS = readFileSync(new URL('../claude/__fixtures__/binary-runs-2.1.351.txt', import.meta.url), 'utf8')
const RUNS = EXCERPTS.split('\n').filter(Boolean).map((line) => line.slice(line.indexOf(' ') + 1))
// The runs joined as the binary keeps them: apart, by a byte no run holds.
const BYTES = new TextEncoder().encode(RUNS.join('\0'))

const EIGHT_SCREENS: ReadonlyArray<[id: string, line: string]> = [
  ['need:214286fc', 'Teammate setup needs your input'],
  ['need:89b3a104', 'choose: install the iTerm2 integration or use tmux'],
  ['need:00091cac', 'Claude proposed a session goal'],
  ['need:66e479fa', 'Claude wants to use your computer'],
  ['need:86fc7742', 'choose: allow or deny the computer-use action'],
  ['need:bc5985b1', 'Waiting for leader to approve network access to'],
  ['need:23ea736e', 'Your cloud session needs an answer before it can start'],
  ['need:8f5c567e', 'Auto mode setup is ready for review'],
  ['need:0c74d64a', 'Auto mode setup flagged some permission rules for review'],
  ['need:5890aa6b', 'choose: make auto mode the default permission mode'],
  ['need:5be4ad3a', 'Auto mode has a classifier billing notice to acknowledge'],
]

describe('claudeWaitLines', () => {
  it('finds each wait line of the eight screens #5640 closes, as its own text (#5640)', () => {
    const lines = claudeWaitLines(RUNS)
    for (const [, line] of EIGHT_SCREENS) expect(lines).toContain(line)
    const sources = claudeBinarySources(BYTES, '2.1.351')
    for (const [id, line] of EIGHT_SCREENS) {
      expect(sources).toContainEqual({ id, where: 'claude-code-linux-x64@2.1.351 binary', text: line })
    }
  })

  it('finds the other waits the 2.1.351 binary raises', () => {
    const lines = claudeWaitLines(RUNS)
    expect(lines).toContain('A message from another session needs your approval')
    expect(lines).toContain('A hook run for this remote session requires confirmation')
    expect(lines).toContain('choose: run ultraplan in the cloud')
    expect(lines).toContain('choose: turn computer use on, turn it off, or not now')
    expect(lines).toContain('choose: turn on Remote Control and send, or not now')
  })

  it('gives each line once, in first-seen order', () => {
    const lines = claudeWaitLines(RUNS)
    expect(new Set(lines).size).toBe(lines.length)
    expect(claudeWaitLines(['Teammate setup needs your inputRun', 'An MCP server needs your input', 'Teammate setup needs your input']))
      .toEqual(['Teammate setup needs your input', 'An MCP server needs your input'])
  })

  it('ends a line glued to its neighbour where its own text ends', () => {
    // A flag name.
    expect(claudeWaitLines(['or choose No.Claude proposed a session goalbot_protected_tengu_sorted_giraffe']))
      .toEqual(['Claude proposed a session goal'])
    // A key after a fixed tail.
    expect(claudeWaitLines(['Your cloud session needs an answer before it can startcloud_launch_questionBy continuing']))
      .toEqual(['Your cloud session needs an answer before it can start'])
    // A key after an open line: `mode` stands alone elsewhere in the runs, `modepeer` nowhere.
    expect(claudeWaitLines(['Cannot approve here.org-surveychoose: make auto mode the default permission modepeer_inbound_approval']))
      .toEqual(['choose: make auto mode the default permission mode'])
    // Kebab text: `action` stands alone in another run.
    expect(claudeWaitLines([
      'Claude wants to use your computerchoose: allow or deny the computer-use actionforget-saved-use-caseText from the server:',
      'The server-side auto mode classifier judged this action dangerous (it gave no explanation)',
    ])).toEqual(['Claude wants to use your computer', 'choose: allow or deny the computer-use action'])
    // A `(`.
    expect(claudeWaitLines(['choose: turn computer use on, turn it off, or not now(file family: no shell tool)']))
      .toEqual(['choose: turn computer use on, turn it off, or not now'])
    // Lowercase prose after a fixed tail.
    expect(claudeWaitLines(['choose: the project this session is sent toAuto mode setup is ready for reviewholds a letter']))
      .toEqual(['choose: the project this session is sent to', 'Auto mode setup is ready for review'])
    // `iTerm2` kept whole: a capital after a lone `i` starts no string.
    expect(claudeWaitLines(['auto_mode_flagged_allowchoose: install the iTerm2 integration or use tmuxMake the terminal wider.']))
      .toEqual(['choose: install the iTerm2 integration or use tmux'])
  })

  it('finds no line in prose that only contains a shape', () => {
    expect(claudeWaitLines(['An action was declined earlier, so this save needs your approval too.'])).toEqual([])
    expect(claudeWaitLines(['This terminal is too short. Make it taller to choose Yes, or choose No.'])).toEqual([])
    const long = 'The settings file in this folder could not be read, so the session that runs here needs your input'
    expect(long.length).toBeGreaterThan(80)
    expect(claudeWaitLines([long])).toEqual([])
    expect(claudeWaitLines(['The session that runs here needs your input'])).toEqual(['The session that runs here needs your input'])
  })
})

describe('printableRuns', () => {
  it('reads printable runs of 12 or more, whole UTF-8 only', () => {
    const enc = (text: string) => [...new TextEncoder().encode(text)]
    const bytes = Uint8Array.from([
      ...enc('first run here'), 0x00,
      ...enc('second run ok'), 0x01,
      ...enc('third’s run ok'), 0xc2, 0x85, // U+0085, a C1 control
      ...enc('fourth run ok'), 0xe2, 0x80, // a cut three-byte sequence
      ...enc('fifth run okay'), 0x00,
      ...enc('eleven’char'), // 11 characters in 13 bytes
    ])
    expect(printableRuns(bytes)).toEqual(['first run here', 'second run ok', 'third’s run ok', 'fourth run ok', 'fifth run okay'])
  })
})
