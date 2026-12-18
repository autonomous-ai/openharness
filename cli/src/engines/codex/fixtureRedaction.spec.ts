import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const DIR = new URL('./__fixtures__/', import.meta.url)

// A committed capture is public: a home, a temp folder, a Windows profile, a key or an email in one is a leak. Captures
// write such paths `<home>` and `<tmp>`.
const LEAKS = [/\/Users\//, /\/private\//, /\/home\//, /\/var\/folders\//, /\b[A-Z]:[\\/]Users\b/i,
  /\bsk-[A-Za-z0-9_-]{16,}/, /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[a-z]{2,}/]

it('holds no home, account, key or machine path in any Codex fixture (#5623)', () => {
  const found = readdirSync(DIR).sort().flatMap((name) => {
    const text = readFileSync(new URL(name, DIR), 'utf8')
    return LEAKS.filter((leak) => leak.test(text)).map((leak) => `${name}: ${leak}`)
  })
  expect(found).toEqual([])
})
