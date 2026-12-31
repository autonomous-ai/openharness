/**
 * Choosing a folder on another computer of one's own (issue 6486): from a second computer of the account, over the relay
 * and sealed end to end, any folder the user there can read is listed, and its Git and preview are read; from the
 * owner's phone too. A paired device stays in the home folder, by whatever name it asks, and one nobody paired asks
 * nothing. What somebody the computer is shared with may ask is in sharedMachines.e2e.ts.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LocalClient } from './harness/client.js'
import { until } from './harness/daemon.js'
import { startFleet, startPhoneMachine, type Fleet, type PhoneMachine } from './harness/fleet.js'
import { RelayPhone } from './harness/relayPhone.js'
import { newIdentity } from '../src/lib/e2ee/core.js'

describe('a folder on another computer of one\'s own', () => {
  let fleet: Fleet, onB: LocalClient, outside: string
  beforeAll(async () => {
    fleet = await startFleet()
    const { backend, a, b } = fleet
    await until('both machines connected to the backend', () => backend.nodeUp(a.machineId) && backend.nodeUp(b.machineId), 30_000)
    onB = await LocalClient.connect(a.daemon, { machineId: b.machineId })
    // On that computer, and in no home of it.
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'elsewhere-')))
    const git = (...args: string[]) => execFileSync('git', ['-C', join(outside, 'work'), '-c', 'user.name=A', '-c', 'user.email=a@example.invalid', '-c', 'commit.gpgsign=false', ...args])
    mkdirSync(join(outside, 'work', 'src'), { recursive: true })
    writeFileSync(join(outside, 'work', 'README.md'), '# Work\n')
    git('init', '-q', '-b', 'trunk')
    git('add', '.')
    git('commit', '-q', '-m', 'first')
  }, 120_000)
  afterAll(async () => {
    onB?.close()
    await fleet?.close()
    if (outside) rmSync(outside, { recursive: true, force: true })
  }, 60_000)

  it('opens in the home, goes up to the top, and into a folder outside the home', async () => {
    const home = await onB.request<{ path: string }>('fs_list_dir', {}, 30_000)
    expect(home.path).not.toBe('/')
    expect(outside.startsWith(realpathSync(home.path)) || outside.startsWith(homedir())).toBe(false)
    expect(await onB.request('fs_list_dir', { path: '/' }, 30_000)).toMatchObject({ path: '/', entries: expect.arrayContaining([{ name: 'usr', isDir: true }]) })
    expect(await onB.request('fs_list_dir', { path: join(outside, 'work') }, 30_000)).toMatchObject({ entries: [{ name: 'src', isDir: true }], truncated: false })
  })

  it('reads the Git, the branch and the preview of the one chosen', async () => {
    const path = join(outside, 'work')
    expect(await onB.request('git_project_info', { path }, 30_000)).toMatchObject({ isGit: true, root: path, branch: 'trunk' })
    expect(await onB.request('scm_project_info', { path }, 30_000)).toMatchObject({ kind: 'git', git: { branch: 'trunk' } })
    expect(await onB.request('project_preview', { path }, 30_000)).toMatchObject({ readme: '# Work\n', branch: 'trunk', changedFiles: 0, commit: { subject: 'first' } })
  })
})

describe('a folder on a computer, asked for from a phone or a device', () => {
  let world: PhoneMachine, outside: string
  const open: RelayPhone[] = []
  const as = async (who: { identity: PhoneMachine['phone']['identity']; token: string }): Promise<RelayPhone> => {
    const phone = new RelayPhone({ backend: world.backend, machineId: world.machine.machineId, machinePub: world.machine.identity.pub, ...who })
    open.push(phone)
    await phone.open()
    return phone
  }
  beforeAll(async () => {
    world = await startPhoneMachine({ wifiDevice: true })
    await until('the machine connected to the backend', () => world.backend.nodeUp(world.machine.machineId), 30_000)
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'elsewhere-')))
    mkdirSync(join(outside, 'work'))
    execFileSync('git', ['-C', outside, 'init', '-q', '-b', 'trunk'])
  }, 120_000)
  afterAll(async () => {
    for (const phone of open) phone.close()
    await world?.close()
    if (outside) rmSync(outside, { recursive: true, force: true })
  }, 60_000)

  it('the owner\'s phone lists it, and reads its Git', async () => {
    const phone = await as(world.phone)
    expect(await phone.request('fs_list_dir', { path: outside }, 30_000)).toMatchObject({ path: outside, entries: [{ name: 'work', isDir: true }] })
    expect(await phone.request('git_project_info', { path: outside }, 30_000)).toMatchObject({ isGit: true, branch: 'trunk' })
    expect(await phone.request('project_preview', { path: outside }, 30_000)).toMatchObject({ path: outside, branch: 'trunk' })
  })

  it('a paired device is refused it, by its name, by `..` and by a link in the home, whatever it says of itself', async () => {
    const home = world.machine.daemon.env.HOME!
    symlinkSync(outside, join(home, 'way-out'), 'junction')
    const device = await as(world.wifi)
    expect(await device.request('fs_list_dir', {}, 30_000)).toMatchObject({ path: realpathSync(home) })
    for (const path of [outside, `${home}/../..`, join(home, 'way-out'), join(home, 'way-out', 'work')]) {
      for (const type of ['fs_list_dir', 'git_project_info', 'scm_project_info', 'project_preview']) {
        expect(await device.request(type, { path, anywhere: true, owner: true, accountOwner: true }, 30_000), `${type} ${path}`).toMatchObject({ error: 'FORBIDDEN' })
      }
    }
    expect(await device.request('fs_list_dir', { drives: true }, 30_000)).toMatchObject({ error: 'FORBIDDEN' })
  })

  it('one that nobody paired gets no session to ask in', async () => {
    await expect(as({ identity: newIdentity(), token: world.phone.token })).rejects.toThrow('denied')
  })
})
