import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { stopOutput } from '../../src/deviceClaude/stop.js'
import { DIAL_SKILLS } from '../../src/devices/dialSkill.js'

// stop.ts's own imports load the CLI's config, which this kit's runs refuse outside cli/'s isolated setup;
// stopOutput uses none of them.
vi.mock('../../src/lib/dialNotice.js', () => ({}))
vi.mock('../../src/lib/sessionSearch/externals/support.js', () => ({}))
vi.mock('../../src/deviceClaude/asked.js', () => ({}))
vi.mock('../../src/deviceClaude/codexTurn.js', () => ({}))

const HERE = import.meta.dirname
const read = (...parts: string[]): string => readFileSync(join(HERE, ...parts), 'utf8')

describe('the climb bases', () => {
  it("flow-climb's base is the shipped Claude text with CLI 0.7.21's Stop hook", () => {
    expect(read('flow-climb', 'baseline', 'SKILL.md')).toBe(DIAL_SKILLS.claude)
    expect(read('flow-climb', 'hooks', 'hooks.json')).toBe(read('flow', 'v10', 'hooks.json'))
    // v10's start answer stays; only the stop answer moves to what 0.7.21 prints.
    const v10 = JSON.parse(read('flow', 'v10', 'harness-answers.json')) as { argv: string[] }[]
    const start = v10.find((answer) => answer.argv.join(' ') === 'device claude start')
    const answers = [start, { argv: ['device', 'claude', 'stop'], stdout: `${stopOutput('claude')}\n`, stop: true }]
    expect(read('flow-climb', 'hooks', 'harness-answers.json')).toBe(`${JSON.stringify(answers, null, 2)}\n`)
  })

  it("flow-codex-climb's base is the shipped Codex text", () => {
    expect(read('flow-codex-climb', 'baseline', 'SKILL.md')).toBe(DIAL_SKILLS.codex)
  })
})
