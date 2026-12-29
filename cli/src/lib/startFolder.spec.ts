import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { leaveOutPaneFolder, type StartPane } from './startFolder.js'

const INSTANCE = 'p1-0.8.6'

describe.each([
  { engine: 'claude', variable: 'CLAUDE_CONFIG_DIR', field: 'claudeHome' },
  { engine: 'codex', variable: 'CODEX_HOME', field: 'codexHome' },
] as const)('a start from the pane of an agent on a folder the person linked (#6416): $engine', ({ engine, variable, field }) => {
  let root: string, data: string, linked: string, start: StartPane
  const saved = (...rows: object[]) => writeFileSync(join(data, 'registry.json'), JSON.stringify(rows))
  const row = (over: object = {}) => ({ engine, tmuxPane: '%7', runtimes: [{ backend: 'tmux', paneId: '%7' }], [field]: linked, ...over })
  const LEFT_OUT = `[env] ${engine} · an added account's folder is not System default's · left out`

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'start-folder-')))
    data = join(root, 'data')
    linked = join(root, 'mine')
    mkdirSync(data)
    mkdirSync(linked)
    start = { pane: '%7', owner: () => ({ dataDir: data }), dataDir: data, linked: (of) => new Set(of === engine ? [linked] : []) }
    saved(row())
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('leaves the folder out, and nothing else', () => {
    const env = { PATH: '/bin', [variable]: linked }
    expect(leaveOutPaneFolder(env, start)).toBe(LEFT_OUT)
    expect(env).toEqual({ PATH: '/bin' })
  })

  it('also once its agent has ended and the pane is the shell it left', () => {
    saved(row({ engine: 'terminal' }))
    const env = { [variable]: linked }
    expect(leaveOutPaneFolder(env, start)).toBe(LEFT_OUT)
    expect(env).toEqual({})
  })

  it('by where both really are: a pane can name it behind a link', () => {
    symlinkSync(linked, join(root, 'link'), 'junction')
    const env = { [variable]: join(root, 'link') }
    expect(leaveOutPaneFolder(env, start)).toBe(LEFT_OUT)
    expect(env).toEqual({})
  })

  it("the person's own shell keeps it, linked or not", () => {
    for (const pane of [undefined, '%9']) {
      const env = { [variable]: linked }
      expect(leaveOutPaneFolder(env, { ...start, pane })).toBeNull()
      expect(env).toEqual({ [variable]: linked })
    }
  })

  it('a pane of another tmux server with the same number decides nothing, nor one of another Harness', () => {
    for (const owner of [() => null, () => ({ dataDir: join(root, 'other') })]) {
      const env = { [variable]: linked }
      expect(leaveOutPaneFolder(env, { ...start, owner })).toBeNull()
      expect(env).toEqual({ [variable]: linked })
    }
  })

  it("a folder typed in that pane is the person's, and so is one the agent has as System default's", () => {
    const typed = { [variable]: join(root, 'typed') }
    expect(leaveOutPaneFolder(typed, start)).toBeNull()
    saved(row({ [field]: null }))
    const standard = { [variable]: linked }
    expect(leaveOutPaneFolder(standard, start)).toBeNull()
    expect([typed, standard]).toEqual([{ [variable]: join(root, 'typed') }, { [variable]: linked }])
  })

  it('one on no list is no account, and stays', () => {
    const env = { [variable]: linked }
    expect(leaveOutPaneFolder(env, { ...start, linked: () => new Set() })).toBeNull()
    expect(env).toEqual({ [variable]: linked })
  })

  it('a record or a list that cannot be read leaves it as it is, and says so in one line with no folder in it', () => {
    const env = { [variable]: linked }
    const kept = '[env] this pane\'s account folder stays · its agent not read'
    writeFileSync(join(data, 'registry.json'), '{')
    expect(leaveOutPaneFolder(env, start)).toBe(kept)
    rmSync(join(data, 'registry.json'))
    expect(leaveOutPaneFolder(env, start)).toBe(kept)
    saved(row())
    expect(leaveOutPaneFolder(env, { ...start, linked: () => { throw new Error(linked) } })).toBe(kept)
    expect(env).toEqual({ [variable]: linked })
  })

  it('on Windows by the pane HARNESS_PANE names, of the same terminal host', () => {
    saved(row({ tmuxPane: '%7', runtimes: [{ backend: 'ptyhost', instance: INSTANCE, paneId: '%7' }] }))
    const windows = { ...start, owner: () => { throw new Error('no tmux there') } }
    const env = { [variable]: linked }
    expect(leaveOutPaneFolder(env, { ...windows, pane: 'p1-0.8.5:%7' })).toBeNull()
    expect(env).toEqual({ [variable]: linked })
    expect(leaveOutPaneFolder(env, { ...windows, pane: `${INSTANCE}:%7` })).toBe(LEFT_OUT)
    expect(env).toEqual({})
  })

  it('asks no tmux and reads nothing where neither variable is set', () => {
    const never = () => { throw new Error('asked') }
    expect(leaveOutPaneFolder({ PATH: '/bin' }, { ...start, owner: never, linked: never })).toBeNull()
  })
})
