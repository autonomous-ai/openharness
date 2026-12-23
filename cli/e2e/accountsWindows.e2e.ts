/**
 * The person's accounts on Windows, end to end (docs/plans/2026-12-18-account-switch-plan.md, task 2.21): a real daemon
 * from the run's bundle, sealed in a throwaway profile whose name has spaces, Vietnamese letters, `'`, `&` and `%`
 * (harness/windowsDaemon.ts). The accounts service runs in the core's process there (masterProcess.ts `masterEnv`), and an
 * engine is npm's `.cmd`, run as its script. The engines are the fakes, behind npm's own shim: nobody signs in to anything.
 * - Claude Code's account by a redirect and Codex's by its one-time code: added, signed in, on the list with its usage,
 *   removed, its folder deleted. System default stays as it was, the files behind the folder's junctions and its hard-linked
 *   history.jsonl too, and no console window opens;
 * - a setup of many files comes while other requests are answered at once: nothing holds the core's thread;
 * - a folder of the person's on the list loses Harness's junction and its path at the next start, and nothing else.
 * Windows only: the Linux and macOS e2e runs find this file and skip it.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { claudeReportPath } from '../src/lib/quotaReports.js'
import type { LocalClient } from './harness/client.js'
import { consoleWindowsDuring } from './harness/consoleWindows.js'
import { until } from './harness/daemon.js'
import { startWindowsAccounts, type WindowsAccounts } from './harness/windowsAccounts.js'
import { PROFILE_NAME, type WindowsDaemon } from './harness/windowsDaemon.js'

type Json = Record<string, any>
type Engine = 'claude' | 'codex'
const ENGINES = ['claude', 'codex'] as const
const RESETS = Math.floor(Date.now() / 1000) + 3 * 3600

/** The setup: as many files as a person with a few plugins has, in folders of ten. */
const FILES = 1_500
/** What a request waits at most while that comes: a person sees no wait. */
const AT_ONCE_MS = 1_000

describe.runIf(process.platform === 'win32')('the accounts on Windows', () => {
  let a: WindowsAccounts
  let d: WindowsDaemon
  let client: LocalClient
  let dir = ''
  let profile = ''

  beforeAll(async () => {
    a = await startWindowsAccounts((engine) => SIGNED_IN[engine]('ada', 12))
    ;({ d, client, dir, profile } = a)
  })
  afterAll(() => a?.close())
  const showLog = (): void => onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })

  /** Whom a fake engine's folder is signed in as, and what is used of a Codex account's 5 hours: Claude Code says its own
   *  in its status line's report. */
  const SIGNED_IN: Record<Engine, (name: string, usedPercent: number) => Json> = {
    claude: (name) => ({ email: `${name}@example.invalid`, orgId: `org-${name}`, orgName: `Organization of ${name}`, subscriptionType: 'max' }),
    codex: (name, usedPercent) => ({ accountId: `account-${name}`, rateLimits: { primary: { usedPercent, windowDurationMins: 300, resetsAt: RESETS } } }),
  }
  const rowsOf = async (engine: Engine, refresh?: string): Promise<Json[]> => {
    const answer = await client.request('accounts_list', refresh ? { refresh } : {}, 60_000)
    expect(answer.error, JSON.stringify(answer)).toBeUndefined()
    return answer.engines.find((each: Json) => each.engine === engine).accounts
  }
  async function add(engine: Engine): Promise<{ id: string; home: string }> {
    const answer = await client.request('accounts_add', { engine, creationId: randomUUID() }, 120_000)
    expect(answer.account, JSON.stringify(answer)).toMatchObject({ engine, made: true })
    return answer.account
  }

  /** A file's id on its disk, by lstat: one file by two names has one. */
  const fileId = (path: string): string => {
    const { dev, ino } = lstatSync(path, { bigint: true })
    return `${dev}:${ino}`
  }
  /** Every file under [folder], by its path, with its text: what an account's junctions and hard links lead to. */
  const filesIn = (folder: string): Record<string, string> => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => {
      const path = join(entry.parentPath, entry.name)
      return [path, readFileSync(path, 'utf8')]
    }))

  /** The account of [engine], from its add to its remove. [signsIn]: the person's part, at the page. */
  async function comesAndGoes(engine: Engine, start: Json, signsIn: (page: Json, home: string, ask: (sent?: Json) => Promise<Json>) => Promise<void>): Promise<void> {
    // Claude Code's history, which the account's folder links to by junctions, and its prompts, by a hard link.
    const standard = join(profile, `.${engine}`)
    if (engine === 'claude') {
      for (const [at, text] of [['projects/-work-app/a.jsonl', '{"a":1}\n'], ['projects/-work-app/b.jsonl', '{"b":1}\n'], ['projects/-work-site/c.jsonl', '{"c":1}\n'], ['history.jsonl', '{"display":"hi"}\n']]) {
        mkdirSync(dirname(join(standard, at)), { recursive: true })
        writeFileSync(join(standard, at), text)
      }
    }
    const account = await add(engine), usedPercent = 34
    expect(account.home).toContain(PROFILE_NAME)
    // Nobody has signed in there yet.
    expect((await rowsOf(engine)).map(({ state }) => state)).toEqual(['in'])

    writeFileSync(join(account.home, 'fake-next-account.json'), JSON.stringify(SIGNED_IN[engine]('grace', usedPercent)))
    const operationId = randomUUID()
    const ask = (sent: Json = {}): Promise<Json> => client.request('engine_sign_in', { operationId, account: account.id, ...sent }, 40_000)
    const reaches = (state: string): Promise<Json> => until(`the sign-in's ${state}`, async () => {
      const answer = await ask()
      // Its own end, and no wait for the time to be up.
      if (answer.error) return { failed: answer }
      return answer.state === state && answer
    }, 60_000).then((answer) => { expect(answer).not.toHaveProperty('failed'); return answer })
    expect(await ask({ start: true, ...start })).toMatchObject({ ok: true })
    await signsIn(await reaches('page'), account.home, ask)
    await reaches('done')

    if (engine === 'claude') {
      const report = claudeReportPath(d.dataDir, account.home)
      mkdirSync(dirname(report), { recursive: true })
      writeFileSync(report, JSON.stringify({ v: 1, at: Date.now(), five_hour: { used_percentage: usedPercent, resets_at: RESETS } }))
    }
    const rows = await rowsOf(engine, account.id)
    expect(rows.map(({ id, state }) => [id, state])).toEqual([[expect.any(String), 'in'], [account.id, 'in']])
    expect(rows[1]).toMatchObject({
      email: engine === 'claude' ? 'grace@example.invalid' : null,
      usage: [{ window: 'five_hour', usedPercent, resetsAt: RESETS * 1000 }],
    })

    const before = filesIn(standard)
    if (engine === 'claude') {
      expect(Object.keys(filesIn(join(standard, 'projects')))).toHaveLength(3)
      expect(readFileSync(join(standard, 'history.jsonl'), 'utf8')).toBe('{"display":"hi"}\n')
      // What the Remove is to take out without following: the history's junction and the prompts' hard link, System
      // default's own file by a second name (claudeHistory.ts). Else the counts after it would prove nothing.
      expect(lstatSync(join(account.home, 'projects')).isSymbolicLink()).toBe(true)
      expect(fileId(join(account.home, 'history.jsonl'))).toBe(fileId(join(standard, 'history.jsonl')))
    }
    expect(await client.request('accounts_remove', { id: account.id }, 60_000)).toMatchObject({ ok: true })
    expect((await rowsOf(engine)).map(({ state }) => state)).toEqual(['in'])
    // Its folder deleted, and nothing behind its junctions and hard links with it: System default as it was, signed in.
    expect(existsSync(account.home)).toBe(false)
    expect(filesIn(standard)).toEqual(before)
    expect(JSON.parse(readFileSync(join(standard, '.fake-account.json'), 'utf8'))).toEqual(SIGNED_IN[engine]('ada', 12))
  }

  it('Claude Code by a redirect and Codex by its one-time code: added, signed in, on the list with its usage and removed, with no console window', async () => {
    showLog()
    expect(d.dataDir).toContain(PROFILE_NAME)
    const said: string[] = []
    expect(await consoleWindowsDuring(dir, async () => {
      await comesAndGoes('claude', {}, async ({ url }, _home, ask) => {
        const page = new URL(url), redirect = new URL(page.searchParams.get('redirect_uri')!), state = page.searchParams.get('state')!
        said.push(state)
        redirect.search = `?code=fake-code&state=${state}`
        expect(await ask({ callback: redirect.href })).toMatchObject({ ok: true })
      })
      await comesAndGoes('codex', { device: true }, async ({ url, userCode }, home) => {
        expect([url, userCode]).toEqual(['https://auth.openai.com/codex/device', expect.stringMatching(/^[A-Z0-9]{4}-[A-Z0-9]{5}$/)])
        said.push(userCode)
        writeFileSync(join(home, 'fake-approved'), '')
      })
    })).toBe('')
    for (const secret of [...said, 'fake-code', 'example.invalid', 'Organization of']) expect(d.log()).not.toContain(secret)
  })

  it('Codex cancelled as it is added: its folder goes with the sign-in, and it is in no list', async () => {
    showLog()
    const { id, home } = await add('codex'), operation = { operationId: randomUUID(), account: id }
    expect(await client.request('engine_sign_in', { ...operation, start: true, device: true }, 40_000)).toMatchObject({ ok: true })
    expect(await client.request('engine_sign_in', { ...operation, cancel: true, left: true }, 40_000)).toMatchObject({ state: 'cancelled' })
    await until('its folder to go', () => !existsSync(home), 60_000)
    expect((await rowsOf('codex')).map(({ state }) => state)).toEqual(['in'])
  }, 180_000)

  it('a setup of many files comes while other requests are answered at once', async () => {
    showLog()
    const skills = join(profile, '.claude', 'skills')
    for (let i = 0; i < FILES; i++) {
      const folder = join(skills, `skill-${Math.floor(i / 10)}`)
      if (i % 10 === 0) mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, `part-${i % 10}.md`), `Part ${i}.\n`.repeat(200))
    }
    const waits: number[] = []
    let comes = true
    const adding = add('claude').finally(() => { comes = false })
    adding.catch(() => {}) // Its failure is the test's below, once the requests have ended.
    while (comes) {
      const asked = performance.now()
      expect(await client.request('fs_list_dir', { path: skills }, 120_000)).toMatchObject({ path: skills })
      waits.push(performance.now() - asked)
    }
    const { home } = await adding
    const there = readdirSync(join(home, 'skills'), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    expect(there).toHaveLength(FILES)
    console.log(`[accounts] ${FILES} files · ${waits.length} requests meanwhile · the longest ${Math.round(Math.max(...waits))} ms`)
    expect(waits.length).toBeGreaterThan(10)
    expect(Math.max(...waits)).toBeLessThan(AT_ONCE_MS)
  })

  // An earlier release took a folder of the person's as an account (#5844). The next start takes Harness's junction out of
  // it and its path off the list, and leaves everything else of it as it was (#5896). Last: it starts the core again.
  it("a folder of the person's on the list: at the next start it loses Harness's junction and its path, and nothing else", async () => {
    showLog()
    const standard = join(profile, '.claude'), mine = join(profile, 'mine'), elsewhere = join(profile, 'elsewhere')
    mkdirSync(join(standard, 'projects', '-mine-app'), { recursive: true })
    for (const name of ['a', 'b', 'c']) writeFileSync(join(standard, 'projects', '-mine-app', `${name}.jsonl`), `{"${name}":1}\n`)
    mkdirSync(mine)
    mkdirSync(elsewhere)
    for (const name of ['n', 'm']) writeFileSync(join(elsewhere, `${name}.md`), `${name}.\n`)
    writeFileSync(join(mine, 'settings.json'), '{}')
    // Harness's, to System default's entry of the same name; and the person's own, elsewhere.
    symlinkSync(join(standard, 'projects'), join(mine, 'projects'), 'junction')
    symlinkSync(elsewhere, join(mine, 'notes'), 'junction')
    // As an older Desktop linked one.
    expect(await client.request('claude_profile_link', { path: mine }, 60_000)).toHaveProperty('profile')
    const listed = (): string[] => JSON.parse(readFileSync(join(d.dataDir, 'claude-profiles.json'), 'utf8'))
    expect(listed()).toContain(mine)
    const projects = filesIn(join(standard, 'projects')), notes = filesIn(elsewhere), own = readlinkSync(join(mine, 'notes'))
    expect([Object.keys(projects).length >= 3, Object.keys(notes).sort()]).toEqual([true, [join(elsewhere, 'm.md'), join(elsewhere, 'n.md')].sort()])

    // The accounts service runs in the core's process here: the core started again is the service's next start.
    const cores = (): number[] => [...d.log().matchAll(/core ready \(pid (\d+)\)/g)].map(([, pid]) => Number(pid))
    const before = cores()
    process.kill(before.at(-1)!)
    await until('the next core', () => cores().length > before.length, 60_000)
    client = await a.reconnect()
    await until("the folder of the person's off the list", () => d.log().includes("[accounts] claude folder of the person's · off the list"), 60_000)
    expect(existsSync(join(mine, 'projects'))).toBe(false)
    expect([filesIn(join(standard, 'projects')), filesIn(elsewhere), readlinkSync(join(mine, 'notes')), readFileSync(join(mine, 'settings.json'), 'utf8')])
      .toEqual([projects, notes, own, '{}'])
    expect(listed()).not.toContain(mine)
  }, 180_000)
})
