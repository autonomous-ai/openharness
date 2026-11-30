import { readdirSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NOTICE_RULES } from './noticeRules.js'

const SRC = join(__dirname, '..')

describe('the rules that are written and off', () => {
  it('Clarify and typing are off', () => {
    expect(NOTICE_RULES).toEqual({ clarify: false, typed: false })
  })

  // Every other unit takes the rules it is given, so one place says which ship, and its specs run each both ways.
  it('are named by the devices alone, and by specs', () => {
    const named = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.[cm]?[jt]sx?$/.test(name) && !/\.(spec|test|e2e)\.ts$/.test(name))
      .filter((name) => /\bNOTICE_RULES\b/.test(readFileSync(join(SRC, name), 'utf8')))
      .map((name) => name.split(sep).join('/'))
    expect(named.sort()).toEqual(['cable/noticeRules.ts', 'services/devices.ts'])
  })

  it('are read from nothing at run time', () => {
    expect(readFileSync(join(SRC, 'cable', 'noticeRules.ts'), 'utf8')).not.toMatch(/\b(?:import|require|process|globalThis)\b/)
  })
})
