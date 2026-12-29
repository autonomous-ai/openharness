// A card's words go only where the adapter types them into that card's own session (`pins`, adapter.ts), or nowhere
// (observed.ts `cardTyper`): #4829 types a card's words for any hooked engine, so every adapter that pins is held to it
// here in one table, and an adapter that loses `pins` drops its terminals' Reply without a word. The app sources' and
// Codex's queue are held where they are tested already (claudeAppSource.spec.ts, codexAppSource.spec.ts `takesCard`;
// observed.spec.ts, Codex's queue).
import { describe, expect, it } from 'vitest'
import type { HostAdapter, Pane } from './adapter.js'
import { createCmuxAppAdapter } from './cmuxApp.js'
import { createHerdrAdapter } from './herdr.js'
import { createKittyAdapter } from './kitty.js'
import { createOrcaAdapter } from './orca.js'
import { createRexAdapter } from './rex.js'
import { tabsTyping } from './tabsType.js'
import { createVscodeAdapter } from './vscode.js'
import { createWeztermAdapter } from './wezterm.js'
import { createZellijAdapter } from './zellij.js'

/** Every dep: none is asked while an adapter is made or says whether it pins, so one that is throws. */
const never = (): never => { throw new Error('no dep is asked to make an adapter') }

const terminals = { terminalOf: never, show: never, scroll: never, pageKeys: never, canType: never, type: never }
/** appLink.ts's deps, which the editors and cmux open their links by. */
const link = { run: never, platform: 'darwin' as const, onPath: never, inFront: never }

/** Each typing adapter, as the devices make it, with the least deps its factory takes. */
const PINNING: ReadonlyArray<[string, () => Pick<HostAdapter, 'pins' | 'type'>]> = [
  ['Orca', () => createOrcaAdapter({ run: never, onPath: never, exists: never, platform: 'darwin' })],
  ['the tabs: iTerm2, Terminal and Ghostty', () =>
    tabsTyping({ line: never, shared: never, process: never, readers: never, processes: never, after: never })],
  ['kitty', () => createKittyAdapter({
    run: never, kitty: never, platform: 'darwin', log: never, uid: 501, socketOwner: never, now: never, socketId: never,
  })],
  ['WezTerm', () => createWeztermAdapter({ run: never, onPath: never, exists: never, platform: 'darwin' })],
  ['Zellij', () => createZellijAdapter({ run: never, zellij: never, platform: 'darwin' })],
  ['Rex', () => createRexAdapter({ run: never, rex: never, platform: 'darwin', uid: 501, front: never, log: never })],
  ['VS Code', () => createVscodeAdapter('vscode', { ...link, terminals })],
  ['Cursor', () => createVscodeAdapter('cursor', { ...link, terminals })],
  ['cmux', () => createCmuxAppAdapter({
    ...link, client: { mode: never, inputState: never, paste: never }, found: never, kindAt: never,
  })],
]

describe('a card\'s words, typed by an adapter', () => {
  it.each(PINNING)('%s holds them to the card\'s session', (_app, make) => {
    const adapter = make()
    expect(adapter.pins).toBe(true)
    expect(typeof adapter.type).toBe('function')
  })

  // herdr's read of the pane names its session only where its Claude Code integration is in: elsewhere a card's words
  // would be refused there, so that pane takes none.
  it('herdr holds them to the card\'s session only in a pane its list names a session in', () => {
    const adapter = createHerdrAdapter({
      run: never, onPath: never, exists: never, platform: 'darwin',
      client: { prompt: never, request: never, socketStamp: never, binary: never },
      front: never, names: (paneId) => paneId === 'w1:p2', log: never,
    })
    const pins = adapter.pins as (pane: Pane) => boolean
    expect(typeof adapter.type).toBe('function')
    expect(pins({ adapter: 'herdr', id: 'w1:p2' })).toBe(true)
    expect(pins({ adapter: 'herdr', id: 'w1:p3' })).toBe(false)
  })
})
