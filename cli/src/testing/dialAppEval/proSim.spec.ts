/**
 * The Pro sim's build (proSim.ts) on injected deps: nothing here compiles. The firmware, cJSON and the cache are
 * folders of this spec's own; the fake `run` plays git, python3 and pro_sim.sh, which writes `<out>/pro_sim` as the real
 * one does.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildProSim, proSimDeps, type ProSimDeps } from './proSim.js'

const CHECKOUT_FW = fileURLToPath(new URL('../../../../devices/harness-pro/firmware', import.meta.url))
const SCRIPT = join(CHECKOUT_FW, 'test', 'pro_sim.sh')
const CLI = fileURLToPath(new URL('../../..', import.meta.url))

let scratch: string[] = []
afterEach(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
  scratch = []
})
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pro-sim-spec-'))
  scratch.push(dir)
  return dir
}
function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
/** A firmware folder holding what the build hashes from it. */
function firmware(): string {
  const fw = folder()
  write(join(fw, 'main', 'app', 'pro_app.c'), 'int pro_app;\n')
  write(join(fw, 'main', 'pod', 'pod.c'), 'int pod;\n')
  write(join(fw, 'scripts', 'gen_fonts.py'), 'print()\n')
  write(join(fw, 'fonts', 'LiberationSans-Regular.ttf'), 'font')
  write(join(fw, 'fonts', 'Inter-SemiBold.ttf'), 'font')
  return fw
}
function idf(): string {
  const dir = folder()
  write(join(dir, 'components', 'json', 'cJSON', 'cJSON.c'), 'int cjson;\n')
  write(join(dir, 'components', 'json', 'cJSON', 'cJSON.h'), '#define CJSON\n')
  return dir
}

type Call = [cmd: string, args: string[]]
interface Fake { deps: Partial<ProSimDeps>; calls: Call[]; builds: () => number }
/** compile: what the fake pro_sim.sh does with its out folder; the default writes the binary and exits 0. */
function fake(over: { env?: NodeJS.ProcessEnv; pillow?: boolean; cc?: boolean; platform?: NodeJS.Platform; git?: number
  compile?: (out: string) => Promise<number>; stderr?: string } = {}): Fake {
  const calls: Call[] = []
  const compile = over.compile ?? (async (out: string) => {
    write(join(out, 'pro_sim'), 'binary')
    return 0
  })
  const deps: Partial<ProSimDeps> = {
    platform: over.platform ?? 'darwin',
    cache: folder(),
    env: over.env ?? { IDF_PATH: idf(), PRO_SIM_FIRMWARE: firmware() },
    has: vi.fn(async (cmd: string) => cmd === 'cc' && over.cc !== false),
    run: vi.fn(async (cmd: string, args: string[]) => {
      calls.push([cmd, args])
      if (cmd === 'git') return over.git ? { code: over.git, stdout: '', stderr: 'not a git repository' }
        : { code: 0, stdout: `c0ffee-${basename(args[1])}\n`, stderr: '' }
      if (cmd === 'python3') return { code: over.pillow === false ? 1 : 0, stdout: '', stderr: '' }
      if (cmd === 'env' && args[2] === SCRIPT) return { code: await compile(args[4]), stdout: '', stderr: over.stderr ?? '' }
      throw new Error(`unexpected command ${cmd} ${args.join(' ')}`)
    }),
  }
  return { deps, calls, builds: () => calls.filter(([cmd]) => cmd === 'env').length }
}
const gitOf = (fw: string): Call => ['git', ['-C', fw, 'rev-parse', '--short', 'HEAD']]

describe('buildProSim reasons, in order', () => {
  it('gives no cc on Windows without running or asking anything', async () => {
    const f = fake({ platform: 'win32' })
    expect(await buildProSim(f.deps)).toEqual({ reason: 'no cc', firmware: 'PRO_SIM_FIRMWARE', commit: null })
    expect(f.deps.run).not.toHaveBeenCalled()
    expect(f.deps.has).not.toHaveBeenCalled()
  })

  it('gives no cc when cc is not on the PATH, before anything else is missing', async () => {
    const f = fake({ cc: false, pillow: false, env: { IDF_PATH: folder(), PRO_SIM_FIRMWARE: firmware() } })
    expect(await buildProSim(f.deps)).toMatchObject({ reason: 'no cc' })
    expect(f.builds()).toBe(0)
  })

  it('gives no python3 with Pillow when importing PIL fails, before a missing cJSON', async () => {
    const f = fake({ pillow: false, env: { IDF_PATH: folder(), PRO_SIM_FIRMWARE: firmware() } })
    expect(await buildProSim(f.deps)).toMatchObject({ reason: 'no python3 with Pillow' })
    expect(f.calls).toContainEqual(['python3', ['-c', 'import PIL']])
    expect(f.builds()).toBe(0)
  })

  it('gives no cJSON at IDF_PATH when cJSON.c is not there', async () => {
    const f = fake({ env: { IDF_PATH: folder(), PRO_SIM_FIRMWARE: firmware() } })
    expect(await buildProSim(f.deps)).toMatchObject({ reason: 'no cJSON at IDF_PATH' })
    expect(f.builds()).toBe(0)
  })

  it('looks for cJSON under the account\'s home esp/esp-idf-5.5.4 when IDF_PATH is not set, whatever HOME says', async () => {
    const home = folder()
    const cjson = join(home, 'esp', 'esp-idf-5.5.4', 'components', 'json', 'cJSON')
    write(join(cjson, 'cJSON.c'), 'int cjson;\n')
    write(join(cjson, 'cJSON.h'), '#define CJSON\n')
    const fw = firmware()
    // vitest's setup points HOME at a temp folder, as here: the account's home is not where HOME says.
    const f = fake({ env: { HOME: folder(), PRO_SIM_FIRMWARE: fw } })
    f.deps.home = home
    expect(await buildProSim(f.deps)).toHaveProperty('bin')
    const build = f.calls.find(([cmd]) => cmd === 'env')
    expect(build?.[1].slice(0, 4)).toEqual([`IDF_PATH=${join(home, 'esp', 'esp-idf-5.5.4')}`, 'bash', SCRIPT, fw])
  })

  it('gives compile failed when pro_sim.sh exits non-zero, and leaves no folder behind', async () => {
    const f = fake({ compile: async (out) => {
      write(join(out, 'pro_fonts.c'), 'half')
      return 1
    } })
    expect(await buildProSim(f.deps)).toMatchObject({ reason: 'compile failed', firmware: 'PRO_SIM_FIRMWARE' })
    expect(readdirSync(f.deps.cache!)).toEqual([])
  })

  it('keeps the end of a failed compile\'s stderr as its detail, at most 2 KB, with no home or temp folder in it', async () => {
    const home = '/home/eval-user'
    const stderr = `${'warning: noise\n'.repeat(400)}${home}/src/fw/main/app/pro_app.c:3:1: error: nope\n`
      + `/usr/bin/ld: ${join(tmpdir(), 'cc1Xy.o')}: undefined reference\n`
    const f = fake({ compile: async () => 1, stderr })
    f.deps.home = home
    const gap = await buildProSim(f.deps) as { reason: string; detail?: string }
    expect(gap.reason).toBe('compile failed')
    expect(gap.detail!.length).toBeLessThanOrEqual(2048)
    expect(gap.detail).toMatch(/^warning: noise\n/)
    expect(gap.detail!.endsWith('<path>/pro_app.c:3:1: error: nope\n/usr/bin/ld: <path>/cc1Xy.o: undefined reference'))
      .toBe(true)
    expect(gap.detail).not.toContain(home)
    expect(gap.detail).not.toContain(tmpdir())
  })

  it('gives cache not private, building nothing, when another account could write to the cache folder', async () => {
    const f = fake()
    const first = await buildProSim(f.deps) as { bin: string }
    chmodSync(f.deps.cache!, 0o777)
    expect(await buildProSim(f.deps)).toMatchObject({ reason: 'cache not private' })
    // Even the build already there is not trusted: anyone could have put it there.
    expect(existsSync(first.bin)).toBe(true)
    expect(f.builds()).toBe(1)
  })

  it('gives cache not private when the cache folder is a link', async () => {
    const f = fake()
    const link = join(folder(), 'cache')
    symlinkSync(f.deps.cache!, link)
    f.deps.cache = link
    expect(await buildProSim(f.deps)).toMatchObject({ reason: 'cache not private' })
    expect(f.builds()).toBe(0)
  })
})

describe('buildProSim builds', () => {
  it('builds this checkout\'s firmware into <cache>/<16 hex>/pro_sim, with its commit', async () => {
    const f = fake({ env: { IDF_PATH: idf() } })
    const built = await buildProSim(f.deps)
    expect(built).toEqual({ bin: expect.stringMatching(/\/[0-9a-f]{16}\/pro_sim$/),
      firmware: 'this checkout', commit: 'c0ffee-firmware' })
    const bin = (built as { bin: string }).bin
    expect(dirname(dirname(bin))).toBe(f.deps.cache)
    expect(existsSync(bin)).toBe(true)
    expect(f.calls).toContainEqual(gitOf(CHECKOUT_FW))
    const build = f.calls.find(([cmd]) => cmd === 'env')!
    expect(build[1].slice(1, 4)).toEqual(['bash', SCRIPT, CHECKOUT_FW])
    // pro_sim.sh writes into a folder of this build's own, beside the one it becomes.
    expect(build[1][4]).toMatch(new RegExp(`^${dirname(bin).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.${process.pid}-`))
  })

  it('creates the cache folder, for this account alone, when it is not there yet', async () => {
    const f = fake()
    f.deps.cache = join(folder(), '.cache', 'harness-pro-sim')
    expect(await buildProSim(f.deps)).toHaveProperty('bin')
    expect(statSync(f.deps.cache).mode & 0o077).toBe(0)
  })

  it('gives the compile 300 s and each probe 30 s', async () => {
    const f = fake()
    await buildProSim(f.deps)
    const bounds = vi.mocked(f.deps.run!).mock.calls.map(([cmd, , ms]) => [cmd, ms])
    expect(bounds).toEqual([['git', 30_000], ['python3', 30_000], ['env', 300_000]])
  })

  it('builds PRO_SIM_FIRMWARE\'s folder and reports it with that folder\'s commit', async () => {
    const fw = firmware()
    const f = fake({ env: { IDF_PATH: idf(), PRO_SIM_FIRMWARE: fw } })
    expect(await buildProSim(f.deps)).toMatchObject({ firmware: 'PRO_SIM_FIRMWARE', commit: `c0ffee-${basename(fw)}` })
    expect(f.calls).toContainEqual(gitOf(fw))
    expect(f.calls.find(([cmd]) => cmd === 'env')?.[1][3]).toBe(fw)
  })

  it('gives a null commit when git cannot read the folder', async () => {
    expect(await buildProSim(fake({ git: 128 }).deps)).toMatchObject({ commit: null })
  })

  it('builds nothing the second time with the same inputs', async () => {
    const f = fake()
    const first = await buildProSim(f.deps)
    const second = await buildProSim(f.deps)
    expect(second).toEqual(first)
    expect(f.builds()).toBe(1)
    expect(f.calls.filter(([cmd]) => cmd === 'python3')).toHaveLength(1)
  })

  it('builds again when the folder of the same inputs has no binary in it', async () => {
    const f = fake()
    const first = await buildProSim(f.deps) as { bin: string }
    rmSync(first.bin)
    write(join(dirname(first.bin), 'pro_fonts.c'), 'left')
    const second = await buildProSim(f.deps) as { bin: string }
    expect(second.bin).toBe(first.bin)
    expect(existsSync(second.bin)).toBe(true)
    expect(f.builds()).toBe(2)
  })

  it('caches nothing, and says so, when an input changes while it compiles', async () => {
    const env = { IDF_PATH: idf(), PRO_SIM_FIRMWARE: firmware() }
    const f = fake({ env, compile: async (out) => {
      write(join(out, 'pro_sim'), 'binary')
      // The binary holds some of the old pod.c's inputs and some of the new: it is neither build.
      write(join(env.PRO_SIM_FIRMWARE, 'main', 'pod', 'pod.c'), 'int poe;\n')
      return 0
    } })
    expect(await buildProSim(f.deps)).toMatchObject({ reason: 'inputs changed during the build' })
    expect(readdirSync(f.deps.cache!)).toEqual([])
  })

  it('gives a new folder when one byte of a main/ file changes', async () => {
    const f = fake()
    const first = await buildProSim(f.deps) as { bin: string }
    write(join(f.deps.env!.PRO_SIM_FIRMWARE!, 'main', 'pod', 'pod.c'), 'int poe;\n')
    const second = await buildProSim(f.deps) as { bin: string }
    expect(second.bin).not.toBe(first.bin)
    expect(f.builds()).toBe(2)
  })

  it('gives a new folder when a font besides --font\'s changes: gen_fonts.py bakes every font its table names', async () => {
    const f = fake()
    const first = await buildProSim(f.deps) as { bin: string }
    write(join(f.deps.env!.PRO_SIM_FIRMWARE!, 'fonts', 'Inter-SemiBold.ttf'), 'font 2')
    expect((await buildProSim(f.deps) as { bin: string }).bin).not.toBe(first.bin)
  })

  it('gives a new folder when cJSON changes', async () => {
    const f = fake()
    const first = await buildProSim(f.deps) as { bin: string }
    write(join(f.deps.env!.IDF_PATH!, 'components', 'json', 'cJSON', 'cJSON.h'), '#define CJSON 2\n')
    expect((await buildProSim(f.deps) as { bin: string }).bin).not.toBe(first.bin)
  })

  it('gives two builds started together the same bin, and leaves no build folder of either', async () => {
    let arrived = 0
    let release!: () => void
    const both = new Promise<void>((done) => { release = done })
    // Each compile waits for the other: both are under way before either renames its folder.
    const f = fake({ compile: async (out) => {
      if (++arrived === 2) release()
      await both
      write(join(out, 'pro_sim'), `binary ${basename(out)}`)
      return 0
    } })
    const [a, b] = await Promise.all([buildProSim(f.deps), buildProSim(f.deps)]) as Array<{ bin: string }>
    expect(f.builds()).toBe(2)
    expect(a.bin).toBe(b.bin)
    expect(existsSync(a.bin)).toBe(true)
    expect(readdirSync(f.deps.cache!)).toEqual([basename(dirname(a.bin))])
  })
})

describe('proSimDeps', () => {
  it('runs the command and args through the module\'s execFile, with no shell', async () => {
    const execFile = vi.fn((_cmd: string, _args: string[], _opts: object, done: (e: Error | null, out: string, err: string) => void) => {
      done(null, 'out', 'err')
    })
    const deps = proSimDeps({ execFile } as unknown as Parameters<typeof proSimDeps>[0])
    expect(await deps.run('python3', ['-c', 'import PIL'], 1000)).toEqual({ code: 0, stdout: 'out', stderr: 'err' })
    expect(execFile).toHaveBeenCalledOnce()
    const [cmd, args, opts] = execFile.mock.calls[0]
    expect([cmd, args]).toEqual(['python3', ['-c', 'import PIL']])
    expect(opts).not.toHaveProperty('shell')
  })

  it('gives the exit code of a command that fails, and a non-zero one for a command that is not there', async () => {
    const fail = (code: number | string) => proSimDeps({ execFile: vi.fn((_c: string, _a: string[], _o: object,
      done: (e: Error | null, out: string, err: string) => void) => {
      done(Object.assign(new Error('failed'), { code }), '', 'why')
    }) } as unknown as Parameters<typeof proSimDeps>[0])
    expect(await fail(3).run('cc', [], 1000)).toEqual({ code: 3, stdout: '', stderr: 'why' })
    expect((await fail('ENOENT').run('cc', [], 1000)).code).not.toBe(0)
  })

  it('kills a command that outlives its bound, and gives it a non-zero code', async () => {
    const execFile = vi.fn((_c: string, _a: string[], _o: object, done: (e: Error | null, out: string, err: string) => void) => {
      // What execFile gives a command it killed at its timeout.
      done(Object.assign(new Error('timed out'), { killed: true, signal: 'SIGKILL', code: null }), '', 'half')
    })
    const deps = proSimDeps({ execFile } as unknown as Parameters<typeof proSimDeps>[0])
    expect((await deps.run('bash', ['pro_sim.sh'], 300_000)).code).not.toBe(0)
    expect(execFile.mock.calls[0][2]).toMatchObject({ timeout: 300_000, killSignal: 'SIGKILL' })
  })

  // CI installs Pillow with `pip --user`, under the runner's home; vitest's HOME, a temp folder, hid it from python3
  // (#4788's first CI run: "no python3 with Pillow").
  it('runs each command with HOME the account\'s home, so python3 finds what pip --user installed', async () => {
    const execFile = vi.fn((_c: string, _a: string[], _o: object, done: (e: Error | null, out: string, err: string) => void) => {
      done(null, '', '')
    })
    await proSimDeps({ execFile } as unknown as Parameters<typeof proSimDeps>[0]).run('python3', ['-c', 'import PIL'], 1000)
    const opts = execFile.mock.calls[0][2] as { env?: NodeJS.ProcessEnv }
    expect(opts.env?.HOME).toBe(userInfo().homedir)
    expect(opts.env?.PATH).toBe(process.env.PATH)
  })

  it('gives the account\'s home from its passwd entry, not HOME', () => {
    expect(proSimDeps({ execFile: vi.fn() } as unknown as Parameters<typeof proSimDeps>[0]).home).toBe(userInfo().homedir)
  })

  it('caches in the checkout\'s cli/node_modules/.cache/harness-pro-sim, which no test run moves and no account shares', () => {
    expect(proSimDeps({ execFile: vi.fn() } as unknown as Parameters<typeof proSimDeps>[0]).cache)
      .toBe(join(CLI, 'node_modules', '.cache', 'harness-pro-sim'))
  })
})
