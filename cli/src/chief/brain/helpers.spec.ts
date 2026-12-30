import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HELPERS } from './helpers.js'

const here = dirname(fileURLToPath(import.meta.url)), chief = join(here, '..')
const sources = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((one) =>
  one.isDirectory() ? (one.name === 'testing' ? [] : sources(join(folder, one.name))) : one.name.endsWith('.ts') && !one.name.endsWith('.spec.ts') ? [join(folder, one.name)] : [])

// Whoever reads their words is named: a helper that is in no list reads them unnamed (part 14, 9).
describe('every helper', () => {
  const named = new Set(HELPERS.map(({ name }) => name))

  it('of a prompt is named', () => {
    const prompts = readdirSync(join(here, 'prompts')).filter((one) => one.endsWith('.md')).map((one) => one.replace(/\.md$/, ''))
    expect(prompts.filter((one) => !named.has(one))).toEqual([])
  })

  it('of a session is named', () => {
    const sessions = sources(chief).flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/openSession\(\{ name: '([\w-]+)'/g)].map(([, name]) => name!))
    expect(sessions.length).toBeGreaterThan(2)
    expect(sessions.filter((one) => !named.has(one))).toEqual([])
  })

  it('is named in chief.md, with where it runs', () => {
    const doc = readFileSync(join(here, '..', '..', '..', '..', 'devices', 'harness-pro', 'docs', 'chief.md'), 'utf8')
    expect(HELPERS.filter(({ name }) => !doc.includes(`\`${name}\``)).map(({ name }) => name)).toEqual([])
  })
})
