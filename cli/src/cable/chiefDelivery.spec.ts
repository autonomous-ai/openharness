import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkFolder } from '../lib/folderCheck.js'
import { ghPath, gitPath } from '../lib/gitOnPath.js'
import { insideGitCheckout } from '../lib/gitProject.js'
import { checkDelivery } from './chiefDelivery.js'

const execFile = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async real => ({ ...await real<typeof import('node:child_process')>(), execFile }))
vi.mock('../lib/gitOnPath.js', () => ({ gitPath: vi.fn(async () => '/tools/git'), ghPath: vi.fn(async () => '/tools/gh') }))
vi.mock('../lib/folderCheck.js', () => ({ checkFolder: vi.fn(async () => 'folder') }))
vi.mock('../lib/gitProject.js', async real => ({
  ...await real<typeof import('../lib/gitProject.js')>(), insideGitCheckout: vi.fn(async () => true),
}))

const cwd = resolve('synthetic-session')
const branch = 'feature/example'
const commit = 'a'.repeat(40)
const other = 'b'.repeat(40)
const origin = 'git@github.com:sample/project.git'
const nameWithOwner = 'Sample/Project'
const local = { branch, commit }
const pushed = { ...local, pushed: true, ci: 'passing' }
const pr = { number: 42, headRefName: branch, headRefOid: commit, headRepository: { nameWithOwner }, reviewDecision: 'APPROVED' }
const target = { oid: commit, statusCheckRollup: { state: 'SUCCESS' } }
const ref = { name: branch, prefix: 'refs/heads/', target }
const repository = { nameWithOwner, ref, pullRequests: { totalCount: 1, nodes: [pr] } }
const reply = (fields = {}) => JSON.stringify({ data: { repository: { ...repository, ...fields } } })
const check = (signal = new AbortController().signal) => checkDelivery(cwd, signal)

type Checkout = { current?: string; head?: string; url?: string }
function answer(remote: string | Error = reply(), checkout: Checkout = {}, changed?: Checkout) {
  execFile.mockImplementation((file: string, args: string[], _options: unknown, done: (error: unknown, result: unknown) => void) => {
    const { head = commit, current = 'refs/heads/' + branch, url = origin } = checkout
    if (file === '/tools/gh') checkout = changed ?? checkout
    const stdout = file === '/tools/gh' ? remote : args.includes('rev-parse') ? head :
      args.includes('symbolic-ref') ? current : args.includes('remote') ? url : ''
    if (stdout instanceof Error) done(stdout, null)
    else done(null, { stdout: stdout + '\n' })
  })
}

describe('checkDelivery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    answer()
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('reports a push and the matching open PR only for the full commit on the live origin branch', async () => {
    expect(await check()).toEqual({ ...local, pushed: true, ci: 'passing', pr: 42, review: 'APPROVED' })
  })

  it('does not infer a push or a failure from a different remote head, even when a PR matches', async () => {
    answer(reply({ ref: { ...ref, target: { ...target, oid: other } } }))
    expect(await check()).toEqual(local)
  })

  it('distinguishes an absent ref in a readable repository from an unavailable repository', async () => {
    answer(reply({ ref: null }))
    expect(await check()).toEqual({ ...local, pushed: false })
    answer(JSON.stringify({ data: { repository: null } }))
    expect(await check()).toEqual(local)
  })

  it('runs only bounded reads through the program finders and pins GitHub and origin', async () => {
    await check()
    expect(gitPath).toHaveBeenCalledOnce()
    expect(ghPath).toHaveBeenCalledOnce()
    const commands: string[][] = []
    for (const [file, args, options] of execFile.mock.calls) {
      expect(options.signal).toBeInstanceOf(AbortSignal)
      expect(options.killSignal).toBe('SIGKILL')
      expect(options.maxBuffer).toBeLessThanOrEqual(32 * 1024)
      expect(options.timeout).toBeLessThanOrEqual(4000)
      expect(options.shell).toBeFalsy()
      if (file === '/tools/git') {
        expect(options.cwd).toBe(cwd)
        expect(options.env.GIT_DIR).toBeUndefined()
        expect(options.env.GIT_OPTIONAL_LOCKS).toBe('0')
        expect(options.env.GIT_NO_LAZY_FETCH).toBe('1')
        expect(options.env.GIT_ALLOW_PROTOCOL).toBe('')
        expect(args.slice(0, 3)).toEqual(['--no-pager', '-c', 'core.fsmonitor=false'])
        commands.push(args.slice(3))
      } else {
        expect(file).toBe('/tools/gh')
        expect(options.env.GH_PROMPT_DISABLED).toBe('1')
        expect(args).toEqual(['api', '--hostname', 'github.com', 'graphql', '-f', expect.stringMatching(/^query=query\(/),
          '-f', 'owner=sample', '-f', 'name=project', '-f', 'ref=refs/heads/' + branch, '-f', 'branch=' + branch])
        expect(args[5]).toContain('ref(qualifiedName:$ref)')
        expect(args[5]).toContain('... on Commit { oid statusCheckRollup { state } }')
        expect(args[5]).toContain('states:[OPEN], first:1')
        expect(args[5]).not.toContain(branch)
      }
    }
    const snapshot = [['symbolic-ref', '--quiet', 'HEAD'], ['rev-parse', '--verify', 'HEAD^{commit}'], ['remote', 'get-url', 'origin']]
    expect(commands).toEqual([...snapshot, ...snapshot])
  })

  it.each(['git@alias:sample/project', 'https://github.com.invalid/sample/project', 'https://user@github.com/sample/project',
    'sample/project', 'ssh://git@example.invalid/sample/project', origin + '\nextra', ''])('ignores unsafe or unrecognized origin %s', async url => {
    answer(reply(), { url })
    expect(await check()).toEqual(local)
    expect(ghPath).not.toHaveBeenCalled()
  })

  it.each(['https://github.com/sample/project', 'ssh://git@github.com/sample/project.git'])('accepts %s', async url => {
    answer(reply(), { url })
    expect(await check()).toMatchObject(pushed)
  })

  it.each(['', 'HEAD', 'refs/tags/example', 'refs/heads/--help', 'refs/heads/@file', 'refs/heads/a\nb', 'refs/heads/' + 'a'.repeat(256)])(
    'never asks about a detached or unsafe branch %s', async current => {
      answer(reply(), { current })
      expect(await check()).toEqual({ commit })
      expect(ghPath).not.toHaveBeenCalled()
    })

  it.each(['', commit.slice(0, 8), 'z'.repeat(40), commit + '\n' + other])('requires a full local commit %s', async head => {
    answer(reply(), { head })
    expect(await check()).toEqual({ branch })
    expect(ghPath).not.toHaveBeenCalled()
  })

  it.each([{ head: other }, { current: 'refs/heads/next' }, { url: 'git@github.com:sample/another.git' }])(
    'discards evidence after a checkout change %j', async changed => {
      answer(reply(), {}, changed)
      expect(await check()).toEqual({})
    })

  it.each([
    reply({ nameWithOwner: 'different/project', ref: null }), reply({ ref: undefined }), reply({ ref: { ...ref, name: 'different' } }),
    reply({ ref: { ...ref, prefix: 'refs/tags/' } }), reply({ ref: { ...ref, target: null } }),
    reply({ ref: { ...ref, target: { oid: commit.slice(0, 8) } } }),
    JSON.stringify({ data: { repository: { ...repository, ref: null } }, errors: [{ message: 'private' }] }),
    'not json', 'null', new Error('private'),
  ])('makes no remote claim for errors or incomplete evidence (#%#)', async remote => {
    answer(remote)
    expect(await check()).toEqual(local)
  })

  it.each([
    [{ state: 'PENDING' }, 'pending'], [{ state: 'EXPECTED' }, 'pending'], [{ state: 'ERROR' }, 'failing'],
    [{ state: 'FAILURE', conclusion: 'SUCCESS' }, 'failing'], [null, 'none'], [{ state: 'private' }, undefined],
  ] as const)('reads commit checks without a PR (#%#)', async (statusCheckRollup, ci) => {
    answer(reply({ ref: { ...ref, target: { oid: commit, statusCheckRollup } }, pullRequests: { totalCount: 0, nodes: [] } }))
    expect(await check()).toEqual({ ...pushed, ci })
  })

  it.each([
    { totalCount: 2, nodes: [pr] }, { totalCount: 1, nodes: [] }, { totalCount: 1, nodes: [pr, pr] },
    { totalCount: 1, nodes: { 0: pr } }, ...[
      { headRefName: 'other' }, { headRefOid: other }, { headRepository: { nameWithOwner: 'fork/project' } },
      { headRepository: null }, { number: -1 }, { number: 1.5 }, { number: '42' },
    ].map(row => ({ totalCount: 1, nodes: [{ ...pr, ...row }] })),
  ])('ignores ambiguous, unrelated and malformed PRs (#%#)', async pullRequests => {
    answer(reply({ pullRequests }))
    expect(await check()).toEqual(pushed)
  })

  it.each(['REVIEW_REQUIRED', 'CHANGES_REQUESTED', 'private'])('only reports known decisions (%s)', async reviewDecision => {
    answer(reply({ pullRequests: { totalCount: 1, nodes: [{ ...pr, reviewDecision }] } }))
    expect(await check()).toEqual({ ...pushed, pr: 42, review: reviewDecision === 'private' ? undefined : reviewDecision })
  })

  it('does no work after cancellation, with invalid paths, or outside a reachable checkout', async () => {
    expect(await check(AbortSignal.abort('private'))).toEqual({})
    expect(await checkDelivery('relative', new AbortController().signal)).toEqual({})
    expect(checkFolder).not.toHaveBeenCalled()
    vi.mocked(checkFolder).mockResolvedValueOnce('not-answering')
    expect(await check()).toEqual({})
    expect(insideGitCheckout).not.toHaveBeenCalled()
    vi.mocked(insideGitCheckout).mockResolvedValueOnce(false)
    expect(await check()).toEqual({})
    expect(execFile).not.toHaveBeenCalled()
  })

  it('keeps only verified facts when either program is missing or fails', async () => {
    vi.mocked(gitPath).mockRejectedValueOnce(new Error('private'))
    expect(await check()).toEqual({})
    execFile.mockImplementationOnce((_file, _args, _options, done) => done(new Error('private')))
    expect(await check()).toEqual({ commit })
    vi.mocked(ghPath).mockRejectedValueOnce(new Error('private'))
    expect(await check()).toEqual(local)
  })

  it('stops a late program lookup before it can run gh', async () => {
    const caller = new AbortController()
    vi.mocked(ghPath).mockImplementationOnce(async () => {
      caller.abort('private')
      return '/tools/gh'
    })
    expect(await check(caller.signal)).toEqual({})
    expect(execFile.mock.calls.map(([file]) => file)).toEqual(['/tools/git', '/tools/git', '/tools/git'])
  })

  it('bounds the whole read even when a child never answers and cancels outstanding work', async () => {
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
    execFile.mockImplementationOnce(() => { queueMicrotask(() => deadline.abort()) })
    expect(await check()).toEqual({})
    expect(timeout.mock.calls[0][0]).toBeLessThanOrEqual(6000)
    expect(execFile.mock.calls[0][2].signal.aborted).toBe(true)
    expect(ghPath).not.toHaveBeenCalled()
  })
})
