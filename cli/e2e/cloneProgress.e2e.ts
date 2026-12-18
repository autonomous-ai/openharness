/**
 * A repository cloned in its own pane (#5664), on the real daemon: the create from a GitHub address waits for its clone in
 * the workspaces service, which the apps follow (`project_clone_watch`) and stop (`project_clone_cancel`). A `git` shim
 * on the daemon's PATH clones `slow-repo` slowly, saying its progress as git does, and `stalled-repo` not at all; each
 * starts a child of its own, as git starts its helpers, so a stop must end the whole tree. GitHub is a folder of this
 * test's (the home's `insteadOf`): nothing reaches the network.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'

const gitEnv = (d: IsolatedDaemon) => ({ ...process.env, HOME: d.env.HOME, GIT_CONFIG_NOSYSTEM: '1' })
const git = (d: IsolatedDaemon, cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { env: gitEnv(d), encoding: 'utf8' }).trim()

/** `https://github.com/e2e/<name>.git` for each of [names]: a bare repository with one commit in this test's folder. */
function github(d: IsolatedDaemon, names: string[]): void {
  const remote = join(d.root, 'github')
  for (const name of names) {
    const source = join(d.root, 'sources', name)
    mkdirSync(source, { recursive: true })
    git(d, source, 'init', '-q', '-b', 'main')
    writeFileSync(join(source, 'README.md'), `${name}\n`)
    git(d, source, 'add', '.')
    git(d, source, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', 'commit', '-q', '-m', 'start')
    execFileSync('git', ['clone', '-q', '--bare', source, join(remote, `${name}.git`)], { env: gitEnv(d) })
  }
  writeFileSync(join(d.env.HOME!, '.gitconfig'), `[url "file://${remote}/"]\n\tinsteadOf = https://github.com/e2e/\n`)
}

/** The `git` the daemon runs. A clone of slow-repo says `Receiving objects` from 0 to 100 % over about 6 s, then clones
 *  for real, its own progress unsaid: on a loaded machine the real clone said `Receiving objects: 33% (1/3)` after the
 *  scripted 100 %, and a watch read it (2 of 3 runs beside test:core). One of stalled-repo says one line and waits.
 *  Each starts a child first, and writes its own pid and the child's to `<root>/<repo>.pids`. Anything else is the real git. A clone ignores a broken pipe, as a git in a quiet
 *  phase never meets one: the edge host's death alone must not end it, so the next start's cleanup is what does. */
function shim(d: IsolatedDaemon): void {
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  writeFileSync(join(d.binDir, 'git'), `#!/bin/sh
repo=
for a in "$@"; do case "$a" in *slow-repo*) repo=slow-repo;; *stalled-repo*) repo=stalled-repo;; esac; done
if [ "$1" = clone ] && [ -n "$repo" ]; then
  trap '' PIPE
  sleep 600 &
  child=$!
  echo "$$ $child" > '${d.root}/'$repo'.pids'
  if [ $repo = stalled-repo ]; then printf 'Receiving objects:   1%% (1/100)\\r' >&2; wait $child; exit 1; fi
  i=0
  while [ $i -le 100 ]; do printf 'Receiving objects: %3d%% (%d/100), %d KiB | 100.00 KiB/s\\r' $i $i $((i * 10)) >&2; i=$((i + 5)); sleep 0.3; done
  printf 'Resolving deltas: 100%% (1/1), done.\\n' >&2
  '${real}' "$@" 2>/dev/null
  code=$?
  kill $child 2>/dev/null
  exit $code
fi
exec '${real}' "$@"
`, { mode: 0o755 })
}

const ADDRESS = (name: string) => `https://github.com/e2e/${name}.git`
const running = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const pidsOf = (d: IsolatedDaemon, repo: string): Promise<number[]> => until(`${repo}'s git to start`, () => {
  const file = join(d.root, `${repo}.pids`)
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split(' ').map(Number) : null
}, 30_000, 100)
const stagings = (d: IsolatedDaemon) => readdirSync(join(d.env.HOME!, 'harnesses')).filter(name => name.startsWith('.harness-clone-'))
const edgePid = (d: IsolatedDaemon): number | null => {
  const started = [...d.log().matchAll(/\[harnessd\] service edge started \(pid (\d+)\)/g)]
  return started.length ? Number(started[started.length - 1]![1]) : null
}
const connected = (d: IsolatedDaemon) => d.log().split('[services] workspaces connected').length - 1

type Watched = { revision: number; clone: { repository: string; phase: string; percent?: number } | null }
/** The clone's watch, asked again with each revision it answered, until [done] says so; every answer, in order. */
async function follow(client: LocalClient, name: string, done: (answer: Watched) => boolean): Promise<Watched[]> {
  const seen: Watched[] = []
  let after: number | undefined
  for (let asked = 0; asked < 200; asked++) {
    const answer = await client.request<Watched>('project_clone_watch', { repositoryUrl: ADDRESS(name), ...(after !== undefined ? { after } : {}) }, 30_000)
    seen.push(answer)
    if (done(answer)) return seen
    after = answer.revision
  }
  throw new Error(`the watch of ${name} never ended: ${JSON.stringify(seen.slice(-3))}`)
}
const status = (client: LocalClient, creationId: string) => until(`${creationId} to finish`, async () => {
  const answer = await client.request('agent_create_status', { creationId }, 30_000)
  return answer.state !== 'pending' ? answer : null
}, 240_000, 250)
const start = (client: LocalClient, creationId: string, name: string) =>
  client.request('agent_create', { engine: 'claude', creationId, bypassPermission: true, projectSource: 'remote', repositoryUrl: ADDRESS(name) }, 90_000)

describe('a repository cloned in its own pane', () => {
  let daemon: IsolatedDaemon | undefined
  afterEach(async () => { await daemon?.close(); daemon = undefined })
  const fresh = async (env: Record<string, string> = {}) => {
    const d = await IsolatedDaemon.create({ env: { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200', HARNESSD_SERVICE_MAX_BACKOFF_MS: '1000', ...env } })
    daemon = d
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}`) })
    github(d, ['slow-repo', 'stalled-repo'])
    shim(d)
    await d.start()
    await until('workspaces to connect to the core', () => connected(d) >= 1 || null, 30_000, 100)
    return { d, client: await LocalClient.connect(d) }
  }

  it('a repository start is watched to its end, and the log names no repository', async () => {
    const { d, client } = await fresh()
    expect(await start(client, 'clone-watched-000001', 'slow-repo')).toMatchObject({ state: 'pending' })
    const seen = await follow(client, 'slow-repo', answer => answer.clone?.phase === 'done')
    const percents = seen.map(answer => answer.clone?.percent).filter((percent): percent is number => percent !== undefined)
    expect(new Set(percents).size, JSON.stringify(seen)).toBeGreaterThan(1)
    expect(percents).toEqual([...percents].sort((a, b) => a - b))
    for (const answer of seen) if (answer.clone) expect(answer.clone.repository).toBe('e2e/slow-repo')
    expect(await status(client, 'clone-watched-000001')).toMatchObject({ state: 'created' })
    expect(readFileSync(join(d.env.HOME!, 'harnesses', 'slow-repo', 'README.md'), 'utf8')).toBe('slow-repo\n')
    expect(stagings(d)).toEqual([])
    const lines = d.log().split('\n').filter(line => line.includes('[project]'))
    expect(lines.some(line => line.includes('clone ok over https'))).toBe(true)
    for (const line of lines) for (const word of ['e2e/', 'slow-repo', 'github.com']) expect(line).not.toContain(word)
    client.close()
  }, 120_000)

  it('Cancel stops git and its child', async () => {
    const { d, client } = await fresh()
    await start(client, 'clone-cancelled-0001', 'slow-repo')
    await follow(client, 'slow-repo', answer => answer.clone?.phase === 'receiving')
    const pids = await pidsOf(d, 'slow-repo')
    expect(await client.request('project_clone_cancel', { repositoryUrl: ADDRESS('slow-repo') }, 30_000)).toMatchObject({ cancelled: true })
    expect(await status(client, 'clone-cancelled-0001')).toMatchObject({ state: 'failed', failure: { code: 'CLONE_CANCELLED' } })
    await until('the shim and its child to end', () => pids.every(pid => !running(pid)) || null, 10_000, 100)
    expect(stagings(d)).toEqual([])
    expect(existsSync(join(d.env.HOME!, 'harnesses', 'slow-repo'))).toBe(false)
    client.close()
  }, 120_000)

  it('a stalled clone stops at the watchdog', async () => {
    const { d, client } = await fresh()
    await start(client, 'clone-stalled-000001', 'stalled-repo')
    const pids = await pidsOf(d, 'stalled-repo')
    expect(await status(client, 'clone-stalled-000001')).toMatchObject({ state: 'failed', failure: { code: 'CLONE_TIMEOUT' } })
    await until('the shim and its child to end', () => pids.every(pid => !running(pid)) || null, 10_000, 100)
    expect(stagings(d)).toEqual([])
    client.close()
  }, 240_000)

  it('the edge host killed mid-clone', async () => {
    const { d, client } = await fresh()
    // The stalled clone: it would run on for its 120 s watchdog, which went with the edge host.
    await start(client, 'clone-edge-killed-01', 'stalled-repo')
    await follow(client, 'stalled-repo', answer => answer.clone?.phase === 'receiving')
    const pids = await pidsOf(d, 'stalled-repo')
    expect(stagings(d)).toHaveLength(1)
    process.kill(edgePid(d)!, 'SIGKILL')
    expect(await status(client, 'clone-edge-killed-01')).toMatchObject({ state: 'failed', failure: { code: 'SERVICE_UNAVAILABLE' } })
    await until('workspaces to be back', () => connected(d) >= 2 || null, 60_000, 200)
    // The start of the workspaces that came back stopped what the one that went left cloning, and removed its staging.
    await until('the shim and its child to end', () => pids.every(pid => !running(pid)) || null, 30_000, 100)
    await until('the staging to go', () => stagings(d).length === 0 || null, 30_000, 100)
    expect(d.coresStarted()).toBe(1)
    client.close()
  }, 180_000)
})
