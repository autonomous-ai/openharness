import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { ALLOWED, LETTERS, loadLetters, withLetters } from '../../../assets/browser/keymap.mjs'

/**
 * `xkbcomp -w0 -xkb :1 -` of Xvnc's default keymap in the image (evdev keycodes, pc+us+inet(evdev) symbols), built
 * from xkeyboard-config 2.42 (Debian trixie's xkb-data) and trimmed in its types, compatibility and geometry. Like the
 * measure on Linux (issue #6424), it has 17 named keycodes with no symbols.
 */
const DUMP = readFileSync(new URL('./__fixtures__/xvnc-keymap.xkb', import.meta.url), 'utf8')

/** The keysyms Chrome maps to a key of its own, ui/events/keycodes/keyboard_code_conversion_x.cc,
 *  KeyboardCodeFromXKeysym (chromium/chromium main d1c7dc3806, 162.0.8247.0). */
const CHROME_MAPS = [
  'Tools', 'Launch5', 'Launch6', 'Launch7', 'Launch8', 'Launch9', 'Back', 'Forward', 'Reload', 'Stop', 'Search',
  'Favorites', 'HomePage', 'AudioMute', 'AudioLowerVolume', 'AudioRaiseVolume', 'AudioNext', 'AudioPrev', 'AudioStop',
  'AudioPlay', 'Mail', 'LaunchA', 'LaunchB', 'Calculator', 'WLAN', 'PowerOff', 'Sleep', 'MonBrightnessDown',
  'MonBrightnessUp', 'KbdBrightnessDown', 'KbdBrightnessUp',
].map(name => `XF86${name}`)
/** The keycodes the same file's DefaultKeyboardCodeFromHardwareKeycode names a key for: Chrome reads a key there by
 *  its place when its keysym says nothing to Chrome, as a letter's does (the measure's ó on XF86Forward). */
const CHROME_PLACES = new Set([
  ...Array.from({ length: 0x87 - 0x09 + 1 }, (_, n) => 0x09 + n).filter(code => ![0x5c, 0x62, 0x63, 0x65, 0x78, 0x7e].includes(code)),
  0xa6, 0xa7, 0xb5, 0xd4, 0xe8, 0xe9,
])

const sections = (keymap: string) => [...keymap.matchAll(/^(xkb_\w+) "[^"]*" \{\n[\s\S]*?\n\};$/gm)].map(match => [match[1], match[0]] as const)
const symbolsOf = (keymap: string) => sections(keymap).find(([kind]) => kind === 'xkb_symbols')![1]
const codesOf = (keymap: string) => new Map([...sections(keymap)[0]![1].matchAll(/^\s*<([^>]+)>\s*=\s*(\d+);/gm)].map(match => [match[1]!, Number(match[2])]))
/** Each key's whole entry, by name. */
const keysOf = (keymap: string) => new Map([...symbolsOf(keymap).matchAll(/^\s*key\s+<([^>]+)>\s*\{[^}]*\};/gm)].map(match => [match[1]!, match[0]]))
const keysymsOf = (entry: string) => [...entry.replace(/\w+\[\w+\]/g, '').matchAll(/\[([^\]]*)\]/g)].flatMap(match => match[1]!.split(',').map(sym => sym.trim()))
/** The dump with only its free keycodes for places: every allowed key bound to a keysym that is not. */
const FEW = DUMP.replace(/^\s*key\s+<[^>]+>\s*\{[^}]*\};$/gm, entry => keysymsOf(entry).every(keysym => ALLOWED.has(keysym)) ? entry.replace(/XF86/g, 'Sun') : entry)
/** A code point as xkbcomp names it: libX11 reads U00E0 as Latin-1's 0xe0, U1EA1 as 0x1001ea1, as the viewer sends. */
const named = (letter: string) => `U${letter.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`

describe('the keymap\'s letters (#6424)', () => {
  it('are the 134 Vietnamese letters beyond ASCII, then ä ö ü, each one NFC code point with its capital', () => {
    const vowels = ['a', 'ă', 'â', 'e', 'ê', 'i', 'o', 'ô', 'ơ', 'u', 'ư', 'y']
    const tones = ['', '\u0300', '\u0301', '\u0303', '\u0309', '\u0323']
    const vietnamese = vowels.flatMap(vowel => tones.map(tone => (vowel + tone).normalize('NFC'))).filter(letter => letter > '~')
    expect([...vietnamese, 'đ'].length).toBe(67)
    expect(LETTERS).toEqual([...vietnamese, 'đ', 'ä', 'ö', 'ü'].map(lower => [lower, lower.toUpperCase()]))
    for (const letter of LETTERS.flat()) {
      expect([...letter], letter).toHaveLength(1)
      expect(letter.normalize('NFC')).toBe(letter)
    }
    expect(new Set(LETTERS.flat()).size).toBe(140)
  })

  it('go only on keys whose keysyms Chrome maps to no key of its own', () => {
    for (const keysym of ALLOWED) {
      expect(keysym).toMatch(/^XF86\w+$/)
      expect(CHROME_MAPS, keysym).not.toContain(keysym)
    }
  })

  it('every letter is placed in Xvnc\'s keymap, 8 free keycodes kept, only allowed keys taken, the rest as it was', () => {
    const { keymap, placed, needed } = withLetters(DUMP)
    expect([placed, needed]).toEqual([70, 70])
    // Every section but the symbols is as it was, each once, in order.
    expect(sections(keymap).map(([kind]) => kind)).toEqual(['xkb_keycodes', 'xkb_types', 'xkb_compatibility', 'xkb_symbols', 'xkb_geometry'])
    for (const [kind, text] of sections(DUMP)) if (kind !== 'xkb_symbols') expect(sections(keymap).find(([other]) => other === kind)![1]).toBe(text)
    expect(keymap.startsWith('xkb_keymap {\n')).toBe(true)
    expect(keymap.trimEnd().endsWith('\n};')).toBe(true)
    expect(keymap.split('{').length).toBe(keymap.split('}').length)

    const codes = codesOf(DUMP)
    const before = keysOf(DUMP)
    const after = keysOf(keymap)
    // Each key once, on a named keycode.
    expect(symbolsOf(keymap).match(/^\s*key\s+</gm)).toHaveLength(after.size)
    for (const name of after.keys()) expect(codes.has(name), name).toBe(true)
    const free = (keys: Map<string, string>) => [...codes.keys()].filter(name => !keys.has(name))
    expect(free(before)).toHaveLength(17)
    expect(free(after)).toHaveLength(8)

    const taken = [...after].filter(([name, entry]) => before.get(name) !== entry).map(([name]) => name)
    expect(taken).toHaveLength(70)
    for (const name of taken) {
      if (before.has(name)) expect(keysymsOf(before.get(name)!).every(keysym => ALLOWED.has(keysym)), before.get(name)).toBe(true)
      expect(CHROME_PLACES.has(codes.get(name)!), name).toBe(false)
    }
    // No other key changed, and none went.
    for (const [name, entry] of before) if (!taken.includes(name)) expect(after.get(name)).toBe(entry)

    expect(taken.map(name => keysymsOf(after.get(name)!)).sort()).toEqual(LETTERS.map(pair => pair.map(named)).sort())
    expect(named('à')).toBe('U00E0')
    expect(named('ạ')).toBe('U1EA1')
    // Shift or Caps Lock gives the capital.
    for (const name of taken) expect(after.get(name)).toContain('type= "ALPHABETIC"')
  })

  it('with too few places, the letters go in order, each with its capital, and the rest are left out', () => {
    const { keymap, placed, needed } = withLetters(FEW)
    expect([placed, needed]).toEqual([9, 70])
    const after = keysOf(keymap)
    const letters = [...after.values()].map(keysymsOf).filter(syms => /^U[0-9A-F]{4}$/.test(syms[0]!))
    expect(letters.sort()).toEqual(LETTERS.slice(0, 9).map(pair => pair.map(named)).sort())
  })

  it('loads through xkbcomp, says nothing when all are placed, and one line of counts when not', () => {
    const log = vi.fn()
    const runs: { args: string[]; input?: string }[] = []
    loadLetters((args: string[], input?: string) => { runs.push({ args, input }); return DUMP }, log)
    expect(runs).toEqual([
      { args: ['-w0', '-xkb', ':1', '-'], input: undefined },
      { args: ['-w0', '-', ':1'], input: withLetters(DUMP).keymap },
    ])
    expect(log).not.toHaveBeenCalled()

    loadLetters(() => FEW, log)
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0]).toEqual([expect.stringMatching(/^keymap: 9 of 70 letter keys placed/)])
    expect(log.mock.calls[0]![0]).not.toMatch(/[^\x20-\x7e]|U[0-9A-F]{4}/)
  })
})
