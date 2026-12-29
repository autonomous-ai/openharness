import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { ChiefVolume, isLevel, percentOf } from './chiefVolume.js'

const MAC = 'aa:bb:cc:dd:ee:01'
const file = () => join(mkdtempSync(join(tmpdir(), 'chief-volume-')), 'chief-volume.json')

describe('how loud Chief speaks on a Pro', () => {
  it('is the loudest until the person asks for less, which a restart keeps for that Pro', () => {
    const at = file(), log = vi.fn()
    const volume = new ChiefVolume(at, log)
    expect(volume.of(MAC)).toBe(10)
    volume.set(MAC, 6)
    const again = new ChiefVolume(at, log)
    expect([again.of(MAC), again.of('aa:bb:cc:dd:ee:02')]).toEqual([6, 10])
    // Whose it is, is nobody's to read there.
    expect(Object.keys(JSON.parse(readFileSync(at, 'utf8')) as object)).toEqual([expect.stringMatching(/^[0-9a-f]{16}$/)])
    expect(log).not.toHaveBeenCalled()
  })

  it('asked for here is told to the person\'s other computers, and theirs is taken without telling them again', () => {
    const at = file(), asked = vi.fn(), volume = new ChiefVolume(at, vi.fn(), asked)
    volume.set(MAC, 6)
    const [[pro]] = asked.mock.calls as [[string, number]]
    expect(asked.mock.calls).toEqual([[expect.stringMatching(/^[0-9a-f]{16}$/), 6]])
    expect([volume.heard(pro, 6), volume.heard(pro, 4), volume.of(MAC)]).toEqual([false, true, 4])
    expect(asked).toHaveBeenCalledOnce()
    expect(new ChiefVolume(at, vi.fn()).of(MAC)).toBe(4)
  })

  it('is never more than the Pro\'s power is known to take: at 90 one lost all of it', () => {
    expect([percentOf(1), percentOf(9), percentOf(10)]).toEqual([33, 57, 60])
    expect([1, 10, 0, 11, 7.5, '7', null, undefined].map(isLevel)).toEqual([true, true, false, false, false, false, false, false])
  })

  it('of a file that is not ours is none, and one that cannot be written still holds until a restart', () => {
    for (const text of ['nonsense', '[1]', '{"a":11}', '{"a":"x"}']) {
      const at = file()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      writeFileSync(at, text)
      expect(new ChiefVolume(at, vi.fn()).of(MAC)).toBe(10)
    }
    const log = vi.fn()
    const nowhere = new ChiefVolume(join(file(), 'no', 'such', 'folder.json'), log)
    nowhere.set(MAC, 3)
    expect(nowhere.of(MAC)).toBe(3)
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[chief\] volume not kept · \w+$/))
  })

  it('is kept for the sixteen Pros set last', () => {
    const at = file()
    const volume = new ChiefVolume(at, vi.fn())
    for (let n = 0; n < 17; n++) volume.set(`pro-${n}`, 5)
    volume.set('pro-1', 6)
    volume.set('pro-17', 5)
    const again = new ChiefVolume(at, vi.fn())
    expect(['pro-0', 'pro-1', 'pro-2', 'pro-17'].map((mac) => again.of(mac))).toEqual([10, 6, 10, 5])
  })
})
