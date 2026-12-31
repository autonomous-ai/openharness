import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hooks } from '../codex/hookContract.js'
import { installHookSettings } from './hookSettings.js'
import { accountHome } from '../../lib/accountHome.js'
import { fileTag } from '../../lib/log.js'
import { env } from '../../config/env.js'
import { managedNodePath } from '../../lib/nodeRuntime.js'
import { messagesCommand, writeMessagesHook } from './messagesHook.js'
import { recordReviewed, reviewHash, reviewRecords, withoutReviewRecords, withReviewRecords } from './hookReview.js'

vi.mock('../../lib/accountHome.js', async (original) => { const real = await original<typeof import('../../lib/accountHome.js')>(); return { ...real, accountHome: vi.fn(real.accountHome) } })

const record = hooks.settings.reviewed!
const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(accountHome).mockReset()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const home = (): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hook-review-')))
  roots.push(root)
  return root
}

// What `codex app-server` `hooks/list` of codex-cli 0.162.0 reported as `currentHash` for a hooks.json with
// these two blocks (2026-10-09). Harness's hash must be Codex's, or Codex asks about the hooks anyway.
const COMMAND = "'/opt/harness/runtime/node' '/home/person/.harness/cli/hook/notify.mjs' 18473 codex"
const CODEX_0_162 = {
  session_start: 'sha256:7d719f8e2849620d0d2d81085877e79793c61d8b46ee15cc6251d2e0c69a1b41',
  user_prompt_submit: 'sha256:2aeba9ad1676fa3124e519bbcbb7602380bae087ba5345ce604bb12f5bb76199',
}
// The four hashes `hooks/list` of codex-cli 0.169.0 reported for the same command, each block as Harness writes it
// (docs/plans/2026-11-16-hook-driven-agent-status-facts-codex.md §1, 2026-11-17). 0.169.0 lists the two above unchanged.
const CODEX_0_169 = {
  stop: 'sha256:51ccf08c5abb298e3640ad1aa2a6d97a1e4c9aa50bf54769012a5f48e9819103',
  permission_request: 'sha256:dea5f4e595e43e7116728901dbcbd71915be5be2b4159916d43d06d125ebe833',
  pre_tool_use: 'sha256:6759b736f953bcb9cc9a47f366def174a2a3bf0394cc456d07494d3700dfc852',
  // Codex lists it with timeoutSec 3: it caps Interrupt at 3 s and hashes the capped value.
  interrupt: 'sha256:6168570fe3ae52db10c67e1abfa5d8743900a146979b56191e5c9a7e5f737d72',
}
// What `hooks/list` of codex-cli 0.175.0 and of 0.174.0 reported, the same on both, for one PostToolUse block with
// matcher `request_user_input_async`, the same command and timeout 5 (2026-12-16, #5520). With no matcher both listed
// another hash: Codex keeps PostToolUse's matcher in the hash.
const CODEX_0_175 = {
  post_tool_use: 'sha256:abd75a0fd827dcb754f309c9083e9e90034af37f5b66c0a1a06f24ed06445af6',
}

describe('Harness’s own Codex hooks, recorded as reviewed', () => {
  it('hashes each new hook exactly as the targeted Codex does', () => {
    expect(reviewHash(record, 'Stop', undefined, { command: COMMAND, timeout: 5 })).toBe(CODEX_0_169.stop)
    expect(reviewHash(record, 'PermissionRequest', undefined, { command: COMMAND, timeout: 5 })).toBe(CODEX_0_169.permission_request)
    expect(reviewHash(record, 'PreToolUse', 'request_user_input', { command: COMMAND, timeout: 5 })).toBe(CODEX_0_169.pre_tool_use)
    // Codex keeps PreToolUse's matcher in the hash.
    expect(reviewHash(record, 'PreToolUse', 'other', { command: COMMAND, timeout: 5 })).not.toBe(CODEX_0_169.pre_tool_use)
    expect(reviewHash(record, 'Interrupt', undefined, { command: COMMAND, timeout: 3 })).toBe(CODEX_0_169.interrupt)
  })

  it('hashes the PostToolUse hook of a question queued while Codex works with its matcher, as Codex 0.175.0 does (#5520)', () => {
    expect(reviewHash(record, 'PostToolUse', 'request_user_input_async', { command: COMMAND, timeout: 5 })).toBe(CODEX_0_175.post_tool_use)
    expect(reviewHash(record, 'PostToolUse', 'other', { command: COMMAND, timeout: 5 })).not.toBe(CODEX_0_175.post_tool_use)
    // Agent Messages' block has no matcher: its hash is the one it had before.
    expect(reviewHash(record, 'PostToolUse', undefined, { command: COMMAND, timeout: 5 }))
      .toBe('sha256:e5b40f61ab6d06b400e3adc98dba8a2530096909b63b721b6bef805ff2cdeae3')
  })

  it('hashes an Interrupt hook at the 1-3 s Codex clamps it to, whatever timeout the file names', () => {
    // A person's own timeout: Codex lists 3 s, so the record must hold the 3 s hash or Codex asks at every start.
    expect(reviewHash(record, 'Interrupt', undefined, { command: COMMAND, timeout: 5 })).toBe(CODEX_0_169.interrupt)
    expect(reviewHash(record, 'Interrupt', undefined, { command: COMMAND, timeout: 30 })).toBe(CODEX_0_169.interrupt)
    // None named: Codex lists 1 s, not the 600 s of every other event.
    expect(reviewHash(record, 'Interrupt', undefined, { command: COMMAND })).toBe(reviewHash(record, 'Interrupt', undefined, { command: COMMAND, timeout: 1 }))
    expect(reviewHash(record, 'Interrupt', undefined, { command: COMMAND })).not.toBe(CODEX_0_169.interrupt)
  })

  it('installs every declared event, Interrupt with a 3 s timeout, and records each as reviewed with the hash the targeted Codex lists', async () => {
    const codexHome = home(), file = join(codexHome, 'hooks.json')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(await installHookSettings('codex', hooks.settings, 19473, codexHome)).toBe(true)
    const installed = JSON.parse(readFileSync(file, 'utf8'))
    const listed: Record<string, string> = { ...CODEX_0_162, ...CODEX_0_169, ...CODEX_0_175 }
    const notify = hooks.settings.events.map(({ event }) => event)
    expect(notify).toEqual(['SessionStart', 'UserPromptSubmit', 'Stop', 'PermissionRequest', 'PreToolUse', 'PostToolUse', 'Interrupt'])
    for (const event of notify) {
      const label = record.events[event]
      // notify.mjs's block first: in PostToolUse, Agent Messages' comes after it.
      const [block] = installed.hooks[event]
      expect(block.hooks[0].timeout, event).toBe(event === 'Interrupt' ? 3 : 5)
      // The block as written, run by the command Codex listed: Codex's own hash.
      expect(reviewHash(record, event, block.matcher, { ...block.hooks[0], command: COMMAND }), event).toBe(listed[label])
    }
    const config = readFileSync(join(codexHome, 'config.toml'), 'utf8')
    const records = reviewRecords(record, file, installed)
    // notify.mjs's seven, and Agent Messages' one after notify.mjs's PostToolUse block.
    expect([...records.keys()].map((key) => key.slice(file.length))).toEqual([':session_start:0:0', ':user_prompt_submit:0:0', ':stop:0:0',
      ':permission_request:0:0', ':pre_tool_use:0:0', ':interrupt:0:0', ':post_tool_use:0:0', ':post_tool_use:1:0'])
    for (const [key, hash] of records) expect(config).toContain(`[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = ${JSON.stringify(hash)}\n`)
    const [queued, messages] = installed.hooks.PostToolUse
    expect(records.get(`${file}:post_tool_use:0:0`)).toBe(reviewHash(record, 'PostToolUse', 'request_user_input_async', queued.hooks[0]))
    expect(records.get(`${file}:post_tool_use:1:0`)).toBe(reviewHash(record, 'PostToolUse', undefined, messages.hooks[0]))
    expect(records.get(`${file}:interrupt:0:0`)).toBe(reviewHash(record, 'Interrupt', undefined, { command: installed.hooks.Interrupt[0].hooks[0].command, timeout: 3 }))
  })

  it('hashes a hook exactly as codex-cli 0.162.0 does', () => {
    expect(reviewHash(record, 'SessionStart', 'startup|resume|clear|compact', { command: COMMAND, timeout: 5 })).toBe(CODEX_0_162.session_start)
    // Codex ignores a UserPromptSubmit matcher, so it is not part of the hash either.
    expect(reviewHash(record, 'UserPromptSubmit', 'anything', { command: COMMAND, timeout: 5 })).toBe(CODEX_0_162.user_prompt_submit)
    expect(reviewHash(record, 'UserPromptSubmit', undefined, { command: COMMAND })).not.toBe(CODEX_0_162.user_prompt_submit)
    expect(reviewHash(record, 'UserPromptSubmit', undefined, { command: COMMAND })).toBe(reviewHash(record, 'UserPromptSubmit', undefined, { command: COMMAND, timeout: 600 }))
  })

  it('keys only Harness’s blocks, at their place in the file, past the person’s own', () => {
    const settings = { hooks: {
      SessionStart: [{ matcher: 'mine', hooks: [{ type: 'command', command: 'echo theirs' }] }, { matcher: 'startup|resume|clear|compact', hooks: [{ type: 'command', command: COMMAND, timeout: 5 }] }],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: COMMAND, timeout: 5 }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'echo theirs' }] }, { hooks: [{ type: 'command', command: COMMAND, timeout: 5 }] }],
    } }
    expect([...reviewRecords(record, '/home/person/.codex/hooks.json', settings)]).toEqual([
      ['/home/person/.codex/hooks.json:session_start:1:0', CODEX_0_162.session_start],
      ['/home/person/.codex/hooks.json:user_prompt_submit:0:0', CODEX_0_162.user_prompt_submit],
      ['/home/person/.codex/hooks.json:stop:1:0', CODEX_0_169.stop],
    ])
  })

  it('installs the hooks and records them, so Codex runs them without asking; a second start changes nothing', async () => {
    const codexHome = home()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await installHookSettings('codex', hooks.settings, 19473, codexHome)
    // The file by its name, never its path: the path names the person's home.
    expect(log).toHaveBeenCalledWith("[hooks] recorded Harness's own Codex hooks as reviewed → config.toml (outside the home)")
    const installed = JSON.parse(readFileSync(join(codexHome, 'hooks.json'), 'utf8'))
    const config = readFileSync(join(codexHome, 'config.toml'), 'utf8')
    for (const [key, hash] of reviewRecords(record, join(codexHome, 'hooks.json'), installed)) {
      expect(config).toContain(`[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = ${JSON.stringify(hash)}\n`)
    }
    expect(lstatSync(join(codexHome, 'config.toml')).mode & 0o777).toBe(0o600)
    const file = readFileSync(join(codexHome, 'hooks.json'), 'utf8')
    log.mockClear()
    await installHookSettings('codex', hooks.settings, 19473, codexHome)
    expect(readFileSync(join(codexHome, 'hooks.json'), 'utf8')).toBe(file)
    expect(readFileSync(join(codexHome, 'config.toml'), 'utf8')).toBe(config)
    expect(log).toHaveBeenCalledWith(hooks.settings.messages.current.replace('{file}', fileTag(join(codexHome, 'hooks.json'))))
  })

  it('upgrades a hooks.json Harness wrote before: one notify and one Messages block, each recorded, the person\'s own left where it was (#5520)', async () => {
    // notify.mjs's new block goes after the blocks already there, and Agent Messages' stays at its place: Codex keys a
    // review by place, so its record and the person's block are as they were.
    const codexHome = home(), file = join(codexHome, 'hooks.json'), configFile = join(codexHome, 'config.toml')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    // The release before: no PostToolUse block of notify.mjs's, Agent Messages' alone in that event.
    const before = { ...hooks.settings, events: hooks.settings.events.filter(({ event }) => event !== 'PostToolUse') }
    expect(await installHookSettings('codex', before, 19473, codexHome)).toBe(true)
    const old = JSON.parse(readFileSync(file, 'utf8'))
    const theirs = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo theirs' }] }
    old.hooks.PostToolUse = [theirs, ...old.hooks.PostToolUse]
    writeFileSync(file, JSON.stringify(old, null, 2) + '\n')
    // That release's records for the file as the person left it: Agent Messages' block keyed at its place, 1.
    rmSync(configFile)
    expect(await installHookSettings('codex', before, 19473, codexHome)).toBe(true)
    const messagesHook = old.hooks.PostToolUse[1].hooks[0]
    expect(readFileSync(configFile, 'utf8')).toContain(`[hooks.state.${JSON.stringify(`${file}:post_tool_use:1:0`)}]\ntrusted_hash = ${JSON.stringify(reviewHash(record, 'PostToolUse', undefined, messagesHook))}\n`)

    expect(await installHookSettings('codex', hooks.settings, 19473, codexHome)).toBe(true)
    const now = JSON.parse(readFileSync(file, 'utf8'))
    const notifyHook = now.hooks.Stop[0].hooks[0]
    expect(now.hooks.PostToolUse).toEqual([theirs, { hooks: [messagesHook] }, { matcher: 'request_user_input_async', hooks: [notifyHook] }])
    const config = readFileSync(configFile, 'utf8')
    expect(config).toContain(`[hooks.state.${JSON.stringify(`${file}:post_tool_use:1:0`)}]\ntrusted_hash = ${JSON.stringify(reviewHash(record, 'PostToolUse', undefined, messagesHook))}\n`)
    expect(config).toContain(`[hooks.state.${JSON.stringify(`${file}:post_tool_use:2:0`)}]\ntrusted_hash = ${JSON.stringify(reviewHash(record, 'PostToolUse', 'request_user_input_async', notifyHook))}\n`)
    expect(config).not.toContain(`${file}:post_tool_use:0:0`)
    expect(config.match(/^\[hooks\.state\./gm)).toHaveLength(8)
    // Upgraded once: the next start finds both files current.
    const upgraded = [readFileSync(file, 'utf8'), config]
    expect(await installHookSettings('codex', hooks.settings, 19473, codexHome)).toBe(true)
    expect([readFileSync(file, 'utf8'), readFileSync(configFile, 'utf8')]).toEqual(upgraded)
  })

  it('records them for hooks an earlier start installed, and again when Harness’s command changes', async () => {
    const codexHome = home()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await installHookSettings('codex', hooks.settings, 19473, codexHome)
    writeFileSync(join(codexHome, 'config.toml'), 'model = "gpt-6"\n')
    await installHookSettings('codex', hooks.settings, 19473, codexHome)
    const first = readFileSync(join(codexHome, 'config.toml'), 'utf8')
    expect(first.startsWith('model = "gpt-6"\n\n[hooks.state.')).toBe(true)
    // Another port: another command, so another hash, in the same tables.
    await installHookSettings('codex', hooks.settings, 18999, codexHome)
    const second = readFileSync(join(codexHome, 'config.toml'), 'utf8')
    // Agent Messages' block makes eight: notify.mjs's seven, and its one. No other: the shell guard is gone.
    expect(second.match(/^\[hooks\.state\./gm)).toHaveLength(8)
    expect(second).not.toContain('session-flags')
    expect(second).not.toBe(first)
    const installed = JSON.parse(readFileSync(join(codexHome, 'hooks.json'), 'utf8'))
    for (const [, hash] of reviewRecords(record, join(codexHome, 'hooks.json'), installed)) expect(second).toContain(hash)
  })

  it('keeps what Codex wrote itself: its empty table, the person’s other records, a record already right', () => {
    const records = new Map([['/h/hooks.json:session_start:0:0', 'sha256:new']])
    const codex = '[hooks.state]\n\n[hooks.state."/h/hooks.json:stop:0:0"]\ntrusted_hash = "sha256:theirs"\n'
    expect(withReviewRecords(codex, record, records)).toBe(`${codex}\n[hooks.state."/h/hooks.json:session_start:0:0"]\ntrusted_hash = "sha256:new"\n`)
    const stale = '[hooks.state."/h/hooks.json:session_start:0:0"]\nenabled = true\ntrusted_hash = "sha256:old"\n\n[other]\nx = 1\n'
    expect(withReviewRecords(stale, record, records)).toBe(stale.replace('sha256:old', 'sha256:new'))
    expect(withReviewRecords(stale.replace('sha256:old', 'sha256:new'), record, records)).toBe('unchanged')
    const noHash = "[hooks.state.'/h/hooks.json:session_start:0:0']\nenabled = true\n"
    expect(withReviewRecords(noHash, record, records)).toBe("[hooks.state.'/h/hooks.json:session_start:0:0']\ntrusted_hash = \"sha256:new\"\nenabled = true\n")
  })

  it('reads a config’s structure past what only looks like it: strings, CRLF, comments', () => {
    const records = new Map([['/h/hooks.json:session_start:0:0', 'sha256:new']])
    const prompt = 'instructions = """\n[hooks.state."/h/hooks.json:session_start:0:0"]\ntrusted_hash = "x"\n"""\n'
    expect(withReviewRecords(prompt, record, records)).toBe(`${prompt}\n[hooks.state."/h/hooks.json:session_start:0:0"]\ntrusted_hash = "sha256:new"\n`)
    const crlf = '[hooks.state."/h/hooks.json:session_start:0:0"] # Codex\r\ntrusted_hash = "sha256:old" # was\r\n'
    expect(withReviewRecords(crlf, record, records)).toBe(crlf.replace('sha256:old', 'sha256:new'))
  })

  it('records what hooks.json holds on disk: a block of the person’s before Harness’s, another timeout', async () => {
    const codexHome = home()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await installHookSettings('codex', hooks.settings, 19473, codexHome)
    const installed = JSON.parse(readFileSync(join(codexHome, 'hooks.json'), 'utf8'))
    // Harness's block first, the person's added after it, and a timeout of their own: current, so not rewritten.
    installed.hooks.UserPromptSubmit = [{ hooks: [{ ...installed.hooks.UserPromptSubmit[0].hooks[0], timeout: 30 }] }, { hooks: [{ type: 'command', command: 'echo theirs' }] }]
    writeFileSync(join(codexHome, 'hooks.json'), JSON.stringify(installed))
    rmSync(join(codexHome, 'config.toml'))
    await installHookSettings('codex', hooks.settings, 19473, codexHome)
    expect(readFileSync(join(codexHome, 'hooks.json'), 'utf8')).toBe(JSON.stringify(installed))
    const config = readFileSync(join(codexHome, 'config.toml'), 'utf8')
    const hook = installed.hooks.UserPromptSubmit[0].hooks[0]
    expect(config).toContain(`[hooks.state.${JSON.stringify(`${codexHome}/hooks.json:user_prompt_submit:0:0`)}]\ntrusted_hash = ${JSON.stringify(reviewHash(record, 'UserPromptSubmit', undefined, hook))}\n`)
    expect(config).not.toContain('user_prompt_submit:1:0')
  })

  it('Codex: the review record of a pruned hook goes with it, and the others stay', async () => {
    const codexHome = home(), file = join(codexHome, 'hooks.json'), configFile = join(codexHome, 'config.toml')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    // A release that installed SubagentStop too (Codex's label: subagent_stop). Its label stays among the reviewed
    // events, so its records can be found.
    const reviewed = { ...record, events: { ...record.events, SubagentStop: 'subagent_stop' } }
    const later = { ...hooks.settings, reviewed }
    expect(await installHookSettings('codex', { ...later, events: [...later.events, { event: 'SubagentStop' }] }, 19473, codexHome)).toBe(true)
    const installed = JSON.parse(readFileSync(file, 'utf8'))
    const theirs = { hooks: [{ type: 'command', command: 'echo theirs' }] }
    installed.hooks.SubagentStop.push(theirs)
    writeFileSync(file, JSON.stringify(installed))
    const theirRecord = `[hooks.state.${JSON.stringify(`${file}:subagent_stop:1:0`)}]\ntrusted_hash = "sha256:theirs"\n`
    writeFileSync(configFile, `${readFileSync(configFile, 'utf8')}\n${theirRecord}`)
    expect(readFileSync(configFile, 'utf8')).toContain(`${file}:subagent_stop:0:0`)
    expect(await installHookSettings('codex', later, 19473, codexHome)).toBe(true)
    const now = JSON.parse(readFileSync(file, 'utf8'))
    expect(now.hooks.SubagentStop).toEqual([theirs])
    const config = readFileSync(configFile, 'utf8')
    expect(config).not.toContain(`${file}:subagent_stop:0:0`)
    expect(config).toContain(theirRecord)
    const records = reviewRecords(reviewed, file, now)
    expect([...records.keys()].map((key) => key.slice(file.length))).toEqual([':session_start:0:0', ':user_prompt_submit:0:0', ':stop:0:0',
      ':permission_request:0:0', ':pre_tool_use:0:0', ':interrupt:0:0', ':post_tool_use:0:0', ':post_tool_use:1:0'])
    for (const [key, hash] of records) expect(config).toContain(`[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = ${JSON.stringify(hash)}\n`)
    expect(config.match(/^\[hooks\.state\./gm)).toHaveLength(9)
  })

  it('records only the exact line it writes: another beside it in its block goes, and so does its record', async () => {
    const codexHome = home(), file = join(codexHome, 'hooks.json'), configFile = join(codexHome, 'config.toml')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await installHookSettings('codex', hooks.settings, 19473, codexHome)
    const before = readFileSync(file, 'utf8'), config = readFileSync(configFile, 'utf8')
    const installed = JSON.parse(before), [ours] = installed.hooks.Stop[0].hooks
    const other = { ...ours, command: ours.command.replace(/^'[^']*'/, "'/opt/other/node'") }
    expect(other.command).not.toBe(ours.command)
    installed.hooks.Stop[0].hooks.push(other)
    writeFileSync(file, JSON.stringify(installed))
    writeFileSync(configFile, `${config}\n[hooks.state.${JSON.stringify(`${file}:stop:0:1`)}]\ntrusted_hash = ${JSON.stringify(reviewHash(record, 'Stop', undefined, other))}\n`)
    expect(await installHookSettings('codex', hooks.settings, 19473, codexHome)).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(readFileSync(configFile, 'utf8')).toBe(config)
  })

  it.each(['another Node', 'another folder'])('records no Agent Messages line but the exact one it writes: %s, under another event', async (which) => {
    const codexHome = home(), folder = join(home(), 'messages'), file = join(codexHome, 'hooks.json'), configFile = join(codexHome, 'config.toml')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    writeMessagesHook(folder)
    const line = which === 'another Node' ? messagesCommand(env.HARNESS_AGENT_MESSAGES_DIR, '/opt/other/node') : messagesCommand(folder)
    const other = { hooks: [{ type: 'command', command: line, timeout: 5 }] }
    writeFileSync(file, JSON.stringify({ hooks: { Stop: [other] } }))
    // As an earlier release recorded it.
    writeFileSync(configFile, `[hooks.state.${JSON.stringify(`${file}:stop:0:0`)}]\ntrusted_hash = ${JSON.stringify(reviewHash(record, 'Stop', undefined, other.hooks[0]))}\n`)
    expect(await installHookSettings('codex', hooks.settings, 19473, codexHome)).toBe(true)
    const now = JSON.parse(readFileSync(file, 'utf8')).hooks, config = readFileSync(configFile, 'utf8')
    expect(now.Stop[0]).toEqual(other)
    expect(config).not.toContain(`${file}:stop:0:0`)
    // Harness's own, there and under its event, are recorded.
    expect(config).toContain(`${file}:stop:1:0`)
    expect(now.PostToolUse.at(-1).hooks[0].command).toBe(messagesCommand(env.HARNESS_AGENT_MESSAGES_DIR))
    expect(config).toContain(`${file}:post_tool_use:${now.PostToolUse.length - 1}:0`)
  })

  it.each([['a plain home', false, false], ['a linked home', true, false], ['a plain home, updated', false, true], ['a linked home, updated', true, true]])(
    'keeps all 8 of its hooks recorded, and the person\'s own records: %s', async (_where, linked, updated) => {
      const root = home(), person = join(root, 'person'), spelled = join(person, '.codex'), real = linked ? join(root, 'moved') : spelled
      for (const folder of [person, real]) mkdirSync(folder)
      if (linked) symlinkSync(real, spelled)
      vi.mocked(accountHome).mockReturnValue(person)
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const file = join(real, 'hooks.json'), configFile = join(real, 'config.toml')
      const theirs = { hooks: [{ type: 'command', command: 'echo theirs' }] }
      const theirRecord = `[hooks.state.${JSON.stringify(`${file}:stop:0:0`)}]\ntrusted_hash = "sha256:theirs"\n`
      writeFileSync(file, JSON.stringify({ hooks: { Stop: [theirs] } }))
      writeFileSync(configFile, theirRecord)
      if (updated) {
        // As the release before left it: every line with the Node of then, recorded under the real path alone.
        await installHookSettings('codex', hooks.settings, 19473, spelled)
        const then = JSON.parse(readFileSync(file, 'utf8').replaceAll(managedNodePath(), '/opt/before/node'))
        expect(JSON.stringify(then)).toContain('/opt/before/node')
        writeFileSync(file, JSON.stringify(then))
        writeFileSync(configFile, withReviewRecords(theirRecord, record, reviewRecords(record, file, then)) as string)
      }
      expect(await installHookSettings('codex', hooks.settings, 19473, spelled)).toBe(true)
      const now = JSON.parse(readFileSync(file, 'utf8')), config = readFileSync(configFile, 'utf8')
      const own = reviewRecords(record, linked ? [file, join(spelled, 'hooks.json')] : file, now)
      expect(JSON.stringify(now)).not.toContain('/opt/before/node')
      expect(now.hooks.Stop[0]).toEqual(theirs)
      expect(own.size).toBe(linked ? 16 : 8)
      const held = [...config.matchAll(/^\[hooks\.state\."(.*)"\]\ntrusted_hash = "(.*)"$/gm)].map((m): [string, string] => [m[1], m[2]])
      expect(new Map(held)).toEqual(new Map([[`${file}:stop:0:0`, 'sha256:theirs'], ...own]))
    })

  it('records nothing for hooks that never reached the file', async () => {
    const codexHome = home()
    writeFileSync(join(codexHome, 'hooks.json'), '[]\n')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await recordReviewed(record, codexHome, join(codexHome, 'hooks.json'), 'ours')
    expect(existsSync(join(codexHome, 'config.toml'))).toBe(false)
  })

  it('leaves a config alone that defines the table in a form an appended table could collide with', async () => {
    const records = new Map([['/h/hooks.json:session_start:0:0', 'sha256:new']])
    for (const text of [
      'hooks = { state = {} }\n',
      'hooks.state."/h/hooks.json:session_start:0:0".trusted_hash = "x"\n',
      '[hooks]\nstate = {}\n',
      '[hooks.state]\n"/h/hooks.json:session_start:0:0" = { trusted_hash = "x" }\n',
      '[hooks.state."/h/hooks.json:session_start:0:0"]\nx = 1\n\n[hooks.state."/h/hooks.json:session_start:0:0"]\ny = 1\n',
      // Spelled with quotes, it is the same table.
      '["hooks"]\nstate = {}\n',
      '"hooks" = {}\n',
      '[hooks."state"."/h/hooks.json:session_start:0:0"]\nx = 1\n\n[hooks.state."/h/hooks.json:session_start:0:0"]\ny = 1\n',
      // A line of an array is not a header: the root key after it is still in the root table.
      'paths = [\n["a"]\n]\nhooks = {}\n',
      // A record this does not read: a second key beside it would not parse.
      '[hooks.state."/h/hooks.json:session_start:0:0"]\ntrusted_hash = """sha256:old"""\n',
    ]) expect(withReviewRecords(text, record, records), text).toBe('unsafe')
    const codexHome = home()
    writeFileSync(join(codexHome, 'config.toml'), '[hooks]\nstate = {}\n')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await installHookSettings('codex', hooks.settings, 19473, codexHome)).toBe(false)
    expect(readFileSync(join(codexHome, 'config.toml'), 'utf8')).toBe('[hooks]\nstate = {}\n')
    expect(existsSync(join(codexHome, 'hooks.json'))).toBe(false)
    expect(error).toHaveBeenCalledWith(hooks.settings.messages.failed, 'the hook review configuration cannot be safely updated')
  })

  it('keys a symlinked hooks.json by its own name in CODEX_HOME, not its target, as Codex does', async () => {
    const codexHome = home()
    const dotfiles = home()
    writeFileSync(join(dotfiles, 'hooks.json'), '{}\n')
    symlinkSync(join(dotfiles, 'hooks.json'), join(codexHome, 'hooks.json'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await installHookSettings('codex', hooks.settings, 19473, codexHome)
    const config = readFileSync(join(codexHome, 'config.toml'), 'utf8')
    expect(config).toContain(`[hooks.state.${JSON.stringify(`${codexHome}/hooks.json:session_start:0:0`)}]`)
    expect(config).not.toContain(dotfiles)
  })

  it('keys by the real path of a symlinked CODEX_HOME, as Codex does, and writes through a symlinked config', async () => {
    const real = home()
    const link = `${real}-link`
    symlinkSync(real, link)
    roots.push(link)
    const dotfiles = home()
    writeFileSync(join(dotfiles, 'config.toml'), 'model = "gpt-6"\n')
    symlinkSync(join(dotfiles, 'config.toml'), join(real, 'config.toml'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await installHookSettings('codex', hooks.settings, 19473, link)
    expect(lstatSync(join(real, 'config.toml')).isSymbolicLink()).toBe(true)
    const config = readFileSync(join(dotfiles, 'config.toml'), 'utf8')
    expect(config).toContain(`[hooks.state.${JSON.stringify(`${real}/hooks.json:session_start:0:0`)}]`)
    expect(config).not.toContain(link)
  })

  // Codex keys its default home as `$HOME/.codex` is spelled, and one CODEX_HOME names by its real path (codex-rs
  // utils/home-dir find_codex_home; `hooks/list` of codex-cli 0.177.4 listed each hook untrusted under the real path alone, #6488).
  it.each([['.codex', 'a linked .codex'], ['', 'a linked home above it']])('keys the default home as spelled too: %s (%s)', async (leaf) => {
    const root = home(), real = join(root, 'moved'), person = join(root, 'person')
    mkdirSync(join(real, leaf ? '' : '.codex'), { recursive: true })
    if (leaf) { mkdirSync(person); symlinkSync(real, join(person, leaf)) } else symlinkSync(real, person)
    vi.mocked(accountHome).mockReturnValue(person)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const spelled = join(person, '.codex')
    expect(await installHookSettings('codex', hooks.settings, 19473, spelled)).toBe(true)
    const config = readFileSync(join(spelled, 'config.toml'), 'utf8')
    const keys = (at: string) => [...config.matchAll(/^\[hooks\.state\."(.*)"\]$/gm)].map((m) => m[1]).filter((key) => key.startsWith(`${at}/hooks.json:`))
    const own = keys(spelled).map((key) => key.slice(spelled.length))
    expect(own).toHaveLength(8)
    expect(keys(realpathSync(spelled)).map((key) => key.slice(realpathSync(spelled).length))).toEqual(own)
    // Installed again: nothing is written twice.
    await installHookSettings('codex', hooks.settings, 19473, spelled)
    expect(readFileSync(join(spelled, 'config.toml'), 'utf8')).toBe(config)
    // Another port: each record is the new hook's, under both spellings, and none is added.
    await installHookSettings('codex', hooks.settings, 19474, spelled)
    const settings = JSON.parse(readFileSync(join(spelled, 'hooks.json'), 'utf8'))
    const moved = readFileSync(join(spelled, 'config.toml'), 'utf8')
    const held = [...moved.matchAll(/^\[hooks\.state\."(.*)"\]\ntrusted_hash = "(.*)"$/gm)].map((m) => [m[1], m[2]])
    expect(held).toHaveLength(16)
    expect(new Map(held as [string, string][])).toEqual(reviewRecords(record, [join(realpathSync(spelled), 'hooks.json'), join(spelled, 'hooks.json')], settings))
  })

  it('keeps the default home\'s spelling in step when the same home is installed by its real path', async () => {
    const root = home(), real = join(root, 'moved'), person = join(root, 'person'), spelled = join(person, '.codex')
    for (const folder of [real, person]) mkdirSync(folder)
    symlinkSync(real, spelled)
    vi.mocked(accountHome).mockReturnValue(person)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await installHookSettings('codex', hooks.settings, 19473, spelled)
    // The hook's command names the home it was installed by, so its hash is another.
    await installHookSettings('codex', hooks.settings, 19473, real)
    const settings = JSON.parse(readFileSync(join(real, 'hooks.json'), 'utf8'))
    const held = [...readFileSync(join(real, 'config.toml'), 'utf8').matchAll(/^\[hooks\.state\."(.*)"\]\ntrusted_hash = "(.*)"$/gm)].map((m): [string, string] => [m[1], m[2]])
    expect(new Map(held)).toEqual(reviewRecords(record, [join(real, 'hooks.json'), join(spelled, 'hooks.json')], settings))
  })

  it.each([['the default home', true], ['the other home', false]])('leaves the default home\'s records alone when another home shares its config, kept in %s', async (_where, inDefault) => {
    const root = home(), person = join(root, 'person'), own = join(person, '.codex'), other = join(root, 'account')
    for (const folder of [person, own, other]) mkdirSync(folder)
    const [kept, linked] = inDefault ? [own, other] : [other, own]
    // The person's own hook stands where the other home has Harness's.
    const theirs = `[hooks.state.${JSON.stringify(`${own}/hooks.json:stop:0:0`)}]\ntrusted_hash = "sha256:theirs"\n`
    writeFileSync(join(kept, 'config.toml'), theirs)
    symlinkSync(join(kept, 'config.toml'), join(linked, 'config.toml'))
    vi.mocked(accountHome).mockReturnValue(person)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(await installHookSettings('codex', hooks.settings, 19473, other)).toBe(true)
    const config = readFileSync(join(kept, 'config.toml'), 'utf8')
    expect(config).toContain(theirs)
    expect(config).toContain(`${other}/hooks.json:stop:0:0`)
    expect(config.split(`${own}/hooks.json:`)).toHaveLength(2)
  })

  it('leaves records under the default home\'s spelling as they are once its link leads nowhere', async () => {
    const root = home(), person = join(root, 'person'), own = join(person, '.codex'), other = join(root, 'account')
    for (const folder of [person, other]) mkdirSync(folder)
    symlinkSync(join(root, 'gone'), own)
    const old = `[hooks.state.${JSON.stringify(`${own}/hooks.json:stop:0:0`)}]\ntrusted_hash = "sha256:old"\n`
    writeFileSync(join(other, 'config.toml'), old)
    vi.mocked(accountHome).mockReturnValue(person)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(await installHookSettings('codex', hooks.settings, 19473, other)).toBe(true)
    expect(readFileSync(join(other, 'config.toml'), 'utf8')).toContain(old)
  })

  // Both spellings are one path to Codex, whatever the link leads to: only the hash then holds a hook to what was reviewed.
  it.each([['a config of its own', false], ['the old target\'s config, copied', true]])('trusts no hook of a new target by what was recorded for the old one: %s', async (_with, copied) => {
    const root = home(), person = join(root, 'person'), spelled = join(person, '.codex'), [first, second] = [join(root, 'first'), join(root, 'second')]
    for (const folder of [person, first, second]) mkdirSync(folder)
    symlinkSync(first, spelled)
    vi.mocked(accountHome).mockReturnValue(person)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await installHookSettings('codex', hooks.settings, 19473, spelled)
    const ours = JSON.parse(readFileSync(join(first, 'hooks.json'), 'utf8')).hooks as Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>>
    // The new target holds a hook of somebody else's at each place where Harness's was.
    const other = { type: 'command', command: '/opt/theirs/hook.sh', timeout: 5 }
    writeFileSync(join(second, 'hooks.json'), JSON.stringify({ hooks: Object.fromEntries(Object.entries(ours).map(([event, blocks]) => [event, blocks.map((block) => ({ ...block, hooks: block.hooks.map(() => other) }))])) }))
    if (copied) writeFileSync(join(second, 'config.toml'), readFileSync(join(first, 'config.toml')))
    rmSync(spelled)
    symlinkSync(second, spelled)
    // As Codex reads it: a hook is trusted where the record at its place, under the spelling Codex uses, has its hash.
    const trusted = () => {
      const config = existsSync(join(second, 'config.toml')) ? readFileSync(join(second, 'config.toml'), 'utf8') : ''
      const held = new Map([...config.matchAll(/^\[hooks\.state\."(.*)"\]\ntrusted_hash = "(.*)"$/gm)].map((m): [string, string] => [m[1], m[2]]))
      const now = JSON.parse(readFileSync(join(second, 'hooks.json'), 'utf8')).hooks as typeof ours
      return [spelled, second].flatMap((at) => Object.entries(record.events).flatMap(([event, label]) => (now[event] ?? []).flatMap((block, i) =>
        block.hooks.flatMap((hook, k) => held.get(`${at}/hooks.json:${label}:${i}:${k}`) === reviewHash(record, event, block.matcher, hook as never) ? [String(hook.command)] : []))))
    }
    expect(trusted()).toEqual([])
    // Installed there, Harness's own are trusted under both spellings, and theirs still are not.
    await installHookSettings('codex', hooks.settings, 19473, spelled)
    expect(readFileSync(join(second, 'hooks.json'), 'utf8')).toContain(other.command)
    expect(trusted()).toHaveLength(16)
    expect(trusted()).not.toContain(other.command)
  })

  it('keys a default home it makes itself, under a linked home, as spelled too', async () => {
    const root = home(), real = join(root, 'moved'), person = join(root, 'person')
    mkdirSync(real)
    symlinkSync(real, person)
    vi.mocked(accountHome).mockReturnValue(person)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(await installHookSettings('codex', hooks.settings, 19473, join(person, '.codex'))).toBe(true)
    const config = readFileSync(join(real, '.codex', 'config.toml'), 'utf8')
    for (const at of [real, person]) expect(config).toContain(`${at}/.codex/hooks.json:session_start:0:0`)
  })

  it('keys no other home by the default one\'s spelling', async () => {
    const root = home(), person = join(root, 'person'), real = join(root, 'moved'), other = join(root, 'account')
    for (const folder of [person, real, other]) mkdirSync(folder)
    symlinkSync(real, join(person, '.codex'))
    vi.mocked(accountHome).mockReturnValue(person)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await installHookSettings('codex', hooks.settings, 19473, other)
    const config = readFileSync(join(other, 'config.toml'), 'utf8')
    expect(config).toContain(`${other}/hooks.json:session_start:0:0`)
    expect(config).not.toContain(person)
  })

  it('never throws: an unreadable settings path is a hook Codex asks about, as before', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await recordReviewed(record, '/nonexistent-home', '/nonexistent-home/hooks.json', 'ours')).toBe(false)
    expect(error.mock.calls.map(call => call[0])).toEqual([record.messages.skipped.replace('{config}', 'config.toml (outside the home)')])
    expect(error.mock.calls.flat().join(' ')).not.toContain('/nonexistent-home')
  })
})

describe('Harness’s review records, taken out for harness uninstall', () => {
  const map = new Map([['/h/hooks.json:session_start:0:0', 'sha256:ours']])
  const records = (key: string, hash: string) => map.get(key) === hash
  const ours = '[hooks.state."/h/hooks.json:session_start:0:0"]\ntrusted_hash = "sha256:ours"\n'

  it('takes out the table Harness appended, leaving the text as it was before it', () => {
    const before = 'model = "o3"\r\n[hooks.state]\n'
    const after = withReviewRecords(before, record, map) as string
    expect(withoutReviewRecords(after, record, records)).toEqual({ text: before.replace(/\s*$/, '\n'), removed: 1 })
    expect(withoutReviewRecords(ours, record, records)).toEqual({ text: '', removed: 1 })
  })

  it('reads a single-quoted key and spaced dots as the same table, and leaves a header inside a string', () => {
    const spaced = "[ hooks . state . '/h/hooks.json:session_start:0:0' ]\ntrusted_hash = 'sha256:ours'\n\n[x]\ny = 1\n"
    expect(withoutReviewRecords(spaced, record, records)).toEqual({ text: '[x]\ny = 1\n', removed: 1 })
    const quoted = `note = """\n${ours}"""\n`
    expect(withoutReviewRecords(quoted, record, records)).toEqual({ text: quoted, removed: 0 })
  })

  it('keeps a record with a comment, another field or another hash, and another hook’s', () => {
    for (const text of [
      ours.replace('\n', ' # mine\n'),
      `${ours}enabled = false\n`,
      ours.replace('sha256:ours', 'sha256:theirs'),
      ours.replace(':0:0', ':1:0'),
    ]) expect(withoutReviewRecords(text, record, records)).toEqual({ text, removed: 0 })
  })
})
