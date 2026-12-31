import { execFile } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { ENCRYPTED_DOWN_TYPES, ENCRYPTED_RPC_RESULT_TYPES } from './e2ee/core.js'
import { projectPreview } from './projectPreview.js'
import { writeExecutable } from '../testing/executableFixture.js'

const exec = promisify(execFile)
let root: string
const unrestricted = env.HARNESS_FS_BROWSE_UNRESTRICTED
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-preview-'))
  env.HARNESS_FS_BROWSE_UNRESTRICTED = undefined
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  env.HARNESS_FS_BROWSE_UNRESTRICTED = unrestricted
})
const git = (args: string[]) => exec('git', ['-C', root, ...args])

it('previews existing Git content without running a configured fsmonitor hook', async () => {
  await git(['init', '-b', 'preview'])
  await writeFile(join(root, 'README.md'), '# Project\nExisting content')
  await git(['add', 'README.md'])
  await git(['-c', 'user.name=Preview Author', '-c', 'user.email=preview@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'First commit'])
  await writeFile(join(root, 'README.md'), '# Project\nUpdated content')
  await git(['config', 'core.fsmonitor', `touch ${join(root, 'monitor-ran')}`])
  expect(await projectPreview(root, [root])).toMatchObject({
    readme: '# Project\nUpdated content', branch: 'preview', changedFiles: 1,
    commit: { subject: 'First commit', author: 'Preview Author' }, contributors: ['Preview Author'],
  })
  await expect(readFile(join(root, 'monitor-ran'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('bounds README reads and does not follow README symlinks', async () => {
  const readme = join(root, 'README.md')
  await writeFile(readme, 'a'.repeat(40000))
  const preview = await projectPreview(root, [root])
  expect('readme' in preview && preview.readme?.length).toBe(32768)
  await rm(readme)
  await writeFile(join(root, 'private.txt'), 'private')
  await symlink(join(root, 'private.txt'), readme)
  expect(await projectPreview(root, [root])).not.toHaveProperty('readme', 'private')
})

it('rejects unscoped paths and keeps remote content inside the encrypted RPC', async () => {
  expect(await projectPreview(root)).toEqual({ error: 'FORBIDDEN' })
  expect(await projectPreview('relative')).toEqual({ error: 'INVALID_PATH' })
  expect(await projectPreview(`${root}\n`, [root])).toEqual({ error: 'INVALID_PATH' })
  expect(ENCRYPTED_DOWN_TYPES.has('project_preview')).toBe(true)
  expect(ENCRYPTED_RPC_RESULT_TYPES.has('project_preview_result')).toBe(true)
})

it('previews a folder outside the home for the account\'s owner, and for nobody else', async () => {
  await writeFile(join(root, 'README.md'), '# Elsewhere')
  expect(await projectPreview(root, [], true)).toMatchObject({ readme: '# Elsewhere' })
  expect(await projectPreview(root, [], false)).toEqual({ error: 'FORBIDDEN' })
})

// The preview only looks: what a folder's own Git settings name is run by a person's own Git, never by it.
describe.skipIf(process.platform === 'win32')('runs no program the repository\'s own settings name', () => {
  const author = ['-c', 'user.name=A', '-c', 'user.email=a@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
  let repo: string, ran: string, program: string
  const own = async (...args: string[]) => (await exec('git', ['-C', repo, ...author, ...args])).stdout.trim()
  beforeEach(async () => {
    ;[repo, ran, program] = [join(root, 'repo'), join(root, 'ran'), join(root, 'program')]
    await mkdir(repo)
    writeExecutable(program, `#!/bin/sh\necho ran >> '${ran}'\ncat 2>/dev/null\n`)
    await own('init', '-b', 'main')
    await writeFile(join(repo, 'a.txt'), 'one\n')
    await own('add', '.')
    await own('commit', '-m', 'first')
  })
  const nothingRan = async () => { await expect(readFile(ran)).rejects.toMatchObject({ code: 'ENOENT' }) }

  it('to compare a changed file: the count is left out, and the rest is there', async () => {
    await own('config', 'filter.x.clean', program)
    await writeFile(join(repo, '.gitattributes'), '* filter=x\n')
    await writeFile(join(repo, 'a.txt'), 'two\n')
    const preview = await projectPreview(repo, [root])
    expect(preview).toMatchObject({ branch: 'main', commit: { subject: 'first' } })
    expect(preview).not.toHaveProperty('changedFiles')
    await nothingRan()
  })

  // As Git LFS does: the filter is the person's own, and starts what the repository names as an extension of it.
  it('to compare a changed file through a filter of the person\'s own, which starts it', async () => {
    const theirs = join(root, 'their-gitconfig'), lfs = join(root, 'lfs')
    writeExecutable(lfs, '#!/bin/sh\nexec sh -c "$(git config lfs.extension.x.clean)"\n')
    await writeFile(theirs, `[filter "lfs"]\n\tclean = ${lfs}\n`)
    vi.stubEnv('GIT_CONFIG_GLOBAL', theirs)
    try {
      await own('config', 'lfs.extension.x.clean', program)
      await writeFile(join(repo, '.gitattributes'), '* filter=lfs\n')
      await writeFile(join(repo, 'a.txt'), 'two\n')
      const preview = await projectPreview(repo, [root])
      expect(preview).toMatchObject({ branch: 'main', commit: { subject: 'first' } })
      expect(preview).not.toHaveProperty('changedFiles')
      await nothingRan()
    } finally { vi.unstubAllEnvs() }
  })

  it('to compare a changed file of a repository inside it', async () => {
    const inner = join(repo, 'inner')
    await exec('git', ['clone', '-q', repo, inner])
    await own('add', 'inner')
    await own('commit', '-m', 'with one inside')
    await exec('git', ['-C', inner, 'config', 'filter.x.clean', program])
    await writeFile(join(inner, '.gitattributes'), '* filter=x\n')
    await writeFile(join(inner, 'a.txt'), 'two\n')
    expect(await projectPreview(repo, [root])).toMatchObject({ changedFiles: 0 })
    await nothingRan()
  })

  it('nor reads as one a folder that is only laid out as a repository', async () => {
    const sub = join(repo, 'sub')
    await own('init', '--bare', '-b', 'inside', sub)
    expect(await projectPreview(sub, [root])).toMatchObject({ path: await realpath(sub), branch: undefined })
  })

  it('to check a signature', async () => {
    await own('config', 'log.showSignature', 'true')
    await own('config', 'gpg.program', program)
    const signed = (await own('cat-file', 'commit', 'HEAD')).replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n')
    await writeFile(join(root, 'signed'), `${signed}\n`)
    await own('update-ref', 'HEAD', await own('hash-object', '-t', 'commit', '-w', join(root, 'signed')))
    expect(await projectPreview(repo, [root])).toMatchObject({ commit: { subject: 'first' }, contributors: ['A'] })
    await nothingRan()
  })

  it('to fetch what a partial clone left out', async () => {
    await own('remote', 'add', 'origin', 'ssh://nowhere.invalid/x')
    await appendFile(join(repo, '.git', 'config'), `[core]\n\tsshCommand = ${program}\n\trepositoryformatversion = 1\n[extensions]\n\tpartialClone = origin\n[remote "origin"]\n\tpromisor = true\n`)
    const tree = await own('rev-parse', 'HEAD^{tree}')
    await rm(join(repo, '.git', 'objects', tree.slice(0, 2), tree.slice(2)))
    expect(await projectPreview(repo, [root])).toMatchObject({ branch: 'main' })
    await nothingRan()
  })
})
