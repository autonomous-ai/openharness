// Gives Xvnc the letters of LETTERS on keycodes of their own, once, before Chrome starts (entrypoint.sh, #6424). Xvnc
// puts a keysym it lacks on a free keycode and, once none is left, reuses the oldest of those it added (TigerVNC
// vncInputXKB.c, vncAddKeysym and getReusableKeycode); Chrome reads a reused keycode by its old symbol. It never reuses
// a keycode it did not add, so the daemon sends these letters as keys (rfbShaper.ts) and they arrive whole wherever
// the focus is. Nothing typed passes here.
import { execFileSync } from 'node:child_process'

const VOWELS = ['a', 'ă', 'â', 'e', 'ê', 'i', 'o', 'ô', 'ơ', 'u', 'ư', 'y']
const TONES = ['', '\u0300', '\u0301', '\u0303', '\u0309', '\u0323']

/** Each key's letter and its capital: the 134 Vietnamese letters beyond ASCII, then as many others as the image's
 *  keymap has places for. */
export const LETTERS = [
  ...VOWELS.flatMap(vowel => TONES.map(tone => (vowel + tone).normalize('NFC'))).filter(letter => letter > '~'),
  'đ', 'ä', 'ö', 'ü',
].map(lower => [lower, lower.toUpperCase()])

/**
 * The keysyms of the keys a letter may take: launch and media keys of Xvnc's keymap that Chrome maps to no key of
 * its own (ui/events/keycodes/keyboard_code_conversion_x.cc, KeyboardCodeFromXKeysym, chromium/chromium main
 * d1c7dc3806, 162.0.8247.0). A letter on one Chrome maps, such as XF86Forward, is read as that key, not typed.
 */
export const ALLOWED = new Set([
  'AudioForward', 'AudioMedia', 'AudioMicMute', 'AudioPause', 'AudioPreset', 'AudioRecord', 'AudioRewind', 'Battery',
  'Bluetooth', 'BrightnessAuto', 'Close', 'Copy', 'Cut', 'DOS', 'Display', 'DisplayOff', 'Documents', 'Eject',
  'Explorer', 'Finance', 'Game', 'Go', 'KbdLightOnOff', 'Launch1', 'Launch2', 'Launch3', 'Launch4', 'MailForward',
  'MenuKB', 'Messenger', 'MonBrightnessCycle', 'MyComputer', 'New', 'Next_VMode', 'Open', 'Paste', 'Phone',
  'Prev_VMode', 'RFKill', 'Reply', 'RotateWindows', 'Save', 'ScreenSaver', 'ScrollDown', 'ScrollUp', 'Send', 'Shop',
  'Suspend', 'TaskPane', 'TouchpadOff', 'TouchpadOn', 'TouchpadToggle', 'UWB', 'WWAN', 'WWW', 'WakeUp', 'WebCam', 'Xfer',
].map(name => `XF86${name}`))

/**
 * The keycodes Chrome reads by their place when a key's keysym says nothing to it, as a letter's does (the measure's ó
 * on XF86Forward): those ui/events/keycodes/keyboard_code_conversion_x.cc, DefaultKeyboardCodeFromHardwareKeycode
 * (chromium/chromium main d1c7dc3806, 162.0.8247.0), names a key for. No letter goes on one.
 */
export const CHROME_PLACES = new Set([
  ...Array.from({ length: 0x87 - 0x09 + 1 }, (_, n) => 0x09 + n).filter(code => ![0x5c, 0x62, 0x63, 0x65, 0x78, 0x7e].includes(code)),
  0xa6, 0xa7, 0xb5, 0xd4, 0xe8, 0xe9,
])

/** Free keycodes left for the keysyms Xvnc still adds itself (any other script, emoji). */
const SPARE = 8

/** libX11 reads U00E0 as Latin-1's 0xe0 and U1EA1 as 0x1001ea1: the keysyms the viewer and the daemon send. */
const keysym = letter => `U${letter.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`

/**
 * `dump` (xkbcomp -xkb) with the letters placed, in order, each with its capital: first on keys whose every keysym is
 * ALLOWED, then on named keycodes with no symbols while more than SPARE of them stay free, never on one of
 * CHROME_PLACES or one whose number is not named. How many were placed, of how many.
 */
export function withLetters(dump) {
  const section = kind => [dump.indexOf(kind), dump.indexOf('\n};', dump.indexOf(kind))]
  const [start, end] = section('xkb_symbols')
  let symbols = dump.slice(start, end)
  const keys = [...symbols.matchAll(/^[ \t]*key\s+<([^>]+)>\s*\{([^}]*)\};\n?/gm)]
  const bound = new Set(keys.map(key => key[1]))
  const codes = new Map([...dump.slice(...section('xkb_keycodes')).matchAll(/^\s*<([^>]+)>\s*=\s*(\d+);/gm)].map(code => [code[1], Number(code[2])]))
  const free = [...codes.keys()].filter(name => !bound.has(name))
  const usable = name => codes.has(name) && !CHROME_PLACES.has(codes.get(name))
  // `symbols[Group1]` names a group, not a keysym; `actions[...]` holds no keysym ALLOWED has.
  const keysyms = body => [...body.replace(/\w+\[\w+\]/g, '').matchAll(/\[([^\]]*)\]/g)].flatMap(list => list[1].split(',').map(sym => sym.trim()))
  const allowed = keys.filter(key => keysyms(key[2]).length > 0 && keysyms(key[2]).every(sym => ALLOWED.has(sym)) && usable(key[1]))
  const spares = free.filter(usable).slice(0, Math.max(0, free.length - SPARE))
  const places = [...allowed.map(key => key[1]), ...spares].slice(0, LETTERS.length)
  for (const [entry, name] of allowed) if (places.includes(name)) symbols = symbols.replace(entry, '')
  const added = places.map((name, i) => `\n    key <${name}> { type= "ALPHABETIC", symbols[Group1]= [ ${LETTERS[i].map(keysym).join(', ')} ] };`)
  return { keymap: dump.slice(0, start) + symbols.trimEnd() + added.join('') + dump.slice(end), placed: places.length, needed: LETTERS.length }
}

const xkbcomp = (args, input) => execFileSync('xkbcomp', args, { input, encoding: 'utf8', timeout: 5_000 })

/** Reads Xvnc's keymap on :1 and loads it back with the letters. A letter left out goes as Xvnc adds it. */
export function loadLetters(run = xkbcomp, log = console.log) {
  const { keymap, placed, needed } = withLetters(run(['-w0', '-xkb', ':1', '-']))
  run(['-w0', '-', ':1'], keymap)
  if (placed < needed) log(`keymap: ${placed} of ${needed} letter keys placed; the rest go as Xvnc adds them`)
}
