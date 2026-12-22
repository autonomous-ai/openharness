import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { anotherName, overlapping } from './samePlace.js'

const link = process.platform === 'win32' ? 'junction' : 'dir'
let root = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'same-place-'))
  for (const folder of ['a', 'b', 'a/inner']) mkdirSync(join(root, folder))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('overlapping', () => {
  it('is one place: the same folder, one inside the other, or a link to either', async () => {
    symlinkSync(join(root, 'a'), join(root, 'to-a'), link)
    symlinkSync(join(root, 'a', 'inner'), join(root, 'to-inner'), link)
    for (const [x, y] of [['a', 'a'], ['a', 'a/inner'], ['a/inner', 'a'], ['to-a', 'a'], ['to-inner', 'a'], ['a', 'to-inner']]) {
      expect(await overlapping(join(root, x), join(root, y))).toBe(true)
    }
  })

  it('is not two folders side by side, one named as the start of the other, or one that is not there', async () => {
    mkdirSync(join(root, 'ab'))
    for (const [x, y] of [['a', 'b'], ['a', 'ab'], ['a', 'none']]) expect(await overlapping(join(root, x), join(root, y))).toBe(false)
  })
})

describe('anotherName', () => {
  it('is the same file by a name in another folder', async () => {
    writeFileSync(join(root, 'a', 'f'), 'x')
    linkSync(join(root, 'a', 'f'), join(root, 'b', 'f'))
    expect(await anotherName(join(root, 'a', 'f'), join(root, 'b', 'f'))).toBe(true)
  })

  it('is not the one name reached through a link to its folder, nor another file', async () => {
    writeFileSync(join(root, 'a', 'f'), 'x')
    writeFileSync(join(root, 'b', 'f'), 'x')
    symlinkSync(join(root, 'a'), join(root, 'to-a'), link)
    expect(await anotherName(join(root, 'a', 'f'), join(root, 'to-a', 'f'))).toBe(false)
    expect(await anotherName(join(root, 'a', 'f'), join(root, 'b', 'f'))).toBe(false)
  })

  it('is not a second name in the same folder reached through a link: removing the first leaves the second', async () => {
    writeFileSync(join(root, 'a', 'f'), 'x')
    linkSync(join(root, 'a', 'f'), join(root, 'a', 'g'))
    symlinkSync(join(root, 'a'), join(root, 'to-a'), link)
    // Two names, but [into]'s folder is [at]'s: the drain never asks this of two names in one folder.
    expect(await anotherName(join(root, 'a', 'f'), join(root, 'to-a', 'f'))).toBe(false)
  })
})
