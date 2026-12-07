/** A climb flow stages its candidate's SKILL.md as written, in place of dialSkill.ts's text. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DIAL_SKILLS } from '../../src/devices/dialSkill.js'
import { loadScenarios, type Scenario } from './lib/scenarios.js'
import { skillDescriptionOf, stage, unstage, type Staged } from './lib/stage.js'

const ID = 'add-version-flag'
const DESCRIPTION = 'Use when: the person must answer, decide or act before you can go on.'
const TEXT = `---\nname: dial\ndescription: ${JSON.stringify(DESCRIPTION)}\n---\n\nRing the dial.\n`

const staged: Staged[] = []

afterEach(() => {
  for (const st of staged.splice(0)) unstage(st)
})

function find(): Scenario {
  const s = loadScenarios().find((x) => x.id === ID)
  if (!s) throw new Error(`scenario ${ID} not found`)
  return s
}

function staging(text?: string): Staged {
  const st = stage(find(), 'claude', { skill: true, ...(text !== undefined && { text }) })
  staged.push(st)
  return st
}

const skillFile = (st: Staged): string => readFileSync(join(st.repo, '.claude', 'skills', 'dial', 'SKILL.md'), 'utf8')

describe('a given skill text', () => {
  it('stages a given text as written, for claude', () => {
    const st = staging(TEXT)
    expect(skillFile(st)).toBe(TEXT)
    expect(st.skill).toBe(TEXT)
    expect(st.skills.find(({ name }) => name === 'dial')).toEqual({ name: 'dial', description: DESCRIPTION })
  })

  it("stages dialSkill.ts's text when none is given", () => {
    const st = staging()
    expect(skillFile(st)).toBe(DIAL_SKILLS.claude)
    expect(st.skill).toBe(DIAL_SKILLS.claude)
  })

  it('reads a JSON-quoted description and refuses a text with none', () => {
    expect(skillDescriptionOf(TEXT)).toBe(DESCRIPTION)
    expect(skillDescriptionOf(`---\nname: dial\ndescription: "A: b, \\"c\\"."\n---\n`)).toBe('A: b, "c".')
    for (const text of [
      '---\nname: dial\n---\n\nRing the dial.\n',
      `name: dial\ndescription: ${JSON.stringify(DESCRIPTION)}\n`,
      `---\nname: dial\ndescription: ${JSON.stringify(DESCRIPTION)}\n`,
      '---\nname: dial\ndescription: not quoted\n---\n',
      `---\nname: dial\n---\n\ndescription: ${JSON.stringify(DESCRIPTION)}\n`,
    ]) {
      expect(() => skillDescriptionOf(text), text).toThrow('the skill has no description line')
    }
  })
})
