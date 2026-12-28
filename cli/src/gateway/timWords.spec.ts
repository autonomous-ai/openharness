import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runCommand } from '../lib/logBundleFacts.js'
import { TIM_WORDS_FROM, timSaysTheWords, type TimPlaces } from './timWords.js'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'harness-tim-words-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

const OLD = '1.5.2', plist = (version: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`
const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text) }
/** `plutil` is only on a Mac: elsewhere its answer is the version in the text. */
const run: TimPlaces['run'] = process.platform === 'darwin' ? runCommand : async (_file, args) => {
  const { readFileSync } = await import('node:fs')
  const version = /<string>(.*)<\/string>/.exec(readFileSync(args.at(-1)!, 'utf8'))?.[1]
  return { code: version === undefined ? 1 : 0, stdout: `${version ?? ''}\n`, timedOut: false }
}
const says = (platform: NodeJS.Platform, over: Partial<TimPlaces> = {}) => timSaysTheWords({ platform, home: join(root, 'home'),
  applications: join(root, 'Applications'), env: { LOCALAPPDATA: join(root, 'local') }, run, ...over })

/** One Tim of [version] in each place it is looked for. */
const PLACES: Array<[string, NodeJS.Platform, (version: string) => void]> = [
  ['macOS, for everyone', 'darwin', version => put('Applications/Tim.app/Contents/Info.plist', plist(version))],
  ['macOS, for one person', 'darwin', version => put('home/Applications/Tim.app/Contents/Info.plist', plist(version))],
  ['macOS, not moved to Tim yet', 'darwin', version => put('Applications/Harness.app/Contents/Info.plist', plist(version))],
  ['Windows', 'win32', version => { put('local/Programs/Tim/Tim.exe', ''); put('local/Programs/Tim/current', `${version}\r\n`) }],
  ['Windows, not moved to Tim yet', 'win32', version => { put('local/Programs/Harness/Harness.exe', ''); put('local/Programs/Harness/current', version) }],
  ['Linux', 'linux', version => put('home/.local/share/applications/harness.desktop', `[Desktop Entry]\nName=Tim\nX-Harness-Version=${version}\n`)],
]

it.each(['darwin', 'win32', 'linux'] as const)('%s with no Tim: the CLI alone says them', async platform => {
  expect(await says(platform)).toBe(true)
})

it.each(PLACES)('%s: the first release with them or a newer one, and no other', async (_, platform, install) => {
  for (const [version, expected] of [[TIM_WORDS_FROM, true], ['1.10.0', true], ['2.0.0', true], [OLD, false], ['1.0.0', false],
    ['', false], ['1.5', false], [`${TIM_WORDS_FROM}-beta`, false], ['newest', false]] as const) {
    install(version)
    expect(await says(platform), version).toBe(expected)
  }
})

it('one Tim with them is enough: an older copy beside it may never be opened again, and updates itself if it is', async () => {
  PLACES[0][2](TIM_WORDS_FROM); PLACES[2][2](OLD); put('home/Applications/Tim.app/Contents/Info.plist', 'damaged')
  expect(await says('darwin')).toBe(true)
  PLACES[3][2](TIM_WORDS_FROM); PLACES[4][2](OLD)
  expect(await says('win32')).toBe(true)
})

it('several, all old or not saying their version, hold it back', async () => {
  PLACES[0][2](OLD); PLACES[2][2](OLD); put('home/Applications/Tim.app/Contents/Info.plist', 'damaged')
  expect(await says('darwin')).toBe(false)
  PLACES[3][2](OLD); PLACES[4][2]('')
  expect(await says('win32')).toBe(false)
})

it('a Tim that is there but does not say its version holds it back', async () => {
  put('Applications/Tim.app/Contents/Info.plist', 'damaged')
  expect(await says('darwin')).toBe(false)
  put('local/Programs/Tim/Tim.exe', '')
  expect(await says('win32')).toBe(false)
  // What a Tim before the new words writes.
  put('home/.local/share/applications/harness.desktop', '[Desktop Entry]\nName=Tim\n')
  expect(await says('linux')).toBe(false)
})

it('a place that cannot be looked in holds it back', async () => {
  // Read as a file, a folder is an error other than "not there".
  mkdirSync(join(root, 'home/.local/share/applications/harness.desktop'), { recursive: true })
  expect(await says('linux')).toBe(false)
  expect(await says('win32', { env: {} })).toBe(false)
  expect(await says('win32', { env: { LOCALAPPDATA: 'local' } })).toBe(false)
  PLACES[0][2](TIM_WORDS_FROM)
  expect(await says('darwin', { run: async () => { throw new Error('no plutil') } })).toBe(false)
})

it('Linux: an absolute XDG_DATA_HOME is where the entry is, a relative one is ignored', async () => {
  put('data/applications/harness.desktop', `X-Harness-Version=${OLD}\n`)
  expect(await says('linux', { env: { XDG_DATA_HOME: join(root, 'data') } })).toBe(false)
  expect(await says('linux', { env: { XDG_DATA_HOME: 'data' } })).toBe(true)
})

it('a system Tim is not made for has none', async () => {
  expect(await says('freebsd')).toBe(true)
})
