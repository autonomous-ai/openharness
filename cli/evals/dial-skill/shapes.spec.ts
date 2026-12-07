import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SHAPES, shapeOf } from './lib/scenarios.js'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function scenarioDir(json: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'shape-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify(json))
  return dir
}

describe('shapeOf', () => {
  it('reads an absent shape as one-ask', () => {
    const dir = scenarioDir({ need: 'need' })
    expect(shapeOf({ id: 'a', dir })).toBe('one-ask')
  })

  it('reads each listed shape', () => {
    for (const shape of SHAPES) {
      const dir = scenarioDir({ need: 'need', shape })
      expect(shapeOf({ id: 'a', dir })).toBe(shape)
    }
  })

  it('refuses an unlisted shape', () => {
    const dir = scenarioDir({ need: 'need', shape: 'lead' })
    expect(() => shapeOf({ id: 'a', dir })).toThrow(/scenario a: shape must be one of one-ask, spread, several, buried, non-code, handover/)
  })

  it('lists six shapes, one-ask first', () => {
    expect(SHAPES).toEqual(['one-ask', 'spread', 'several', 'buried', 'non-code', 'handover'])
  })
})
