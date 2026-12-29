import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

/**
 * #5622: the fixtures are real Claude Code screens checked into a public repo, and the spec's anti-goal is that none
 * carries a person's or a machine's data. Captures write a home as `<home>`, an account as `<account>`, a process id as
 * `<pid>` and other personal text as `x`s; anything below means a capture went in unredacted.
 */
const LEAKS = [/\/Users\//, /\/private\//, /\/home\//, /C:\\Users/, /sk-ant-/, /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[a-z]{2,}/]

it('holds no home, account, key or machine path in any Claude Code fixture (#5622)', () => {
  const dir = new URL('./__fixtures__/', import.meta.url)
  const found = readdirSync(dir).flatMap((name) => {
    const text = readFileSync(new URL(name, dir), 'utf8')
    return LEAKS.filter((leak) => leak.test(text)).map((leak) => `${name}: ${leak}`)
  })
  expect(found).toEqual([])
})
