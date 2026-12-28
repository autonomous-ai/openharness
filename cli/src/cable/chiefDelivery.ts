import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { plausibleBranchName } from '../lib/agentNames.js'
import { checkFolder } from '../lib/folderCheck.js'
import { ciOf } from '../lib/github.js'
import { ghPath, gitPath } from '../lib/gitOnPath.js'
import { gitEnv, insideGitCheckout } from '../lib/gitProject.js'
import { githubRepository } from '../lib/gitPullRequest.js'
import { validProjectPath } from '../lib/projectPath.js'

type Delivery = { branch?: string; commit?: string; pushed?: boolean; ci?: string; pr?: number; review?: string }
const exec = promisify(execFile)

// Read the live branch and the rollup on that very commit together. A PR can outlive its branch.
const query = `query($owner:String!, $name:String!, $ref:String!, $branch:String!) {
  repository(owner:$owner, name:$name) {
    nameWithOwner
    ref(qualifiedName:$ref) {
      prefix name target { ... on Commit { oid statusCheckRollup { state } } }
    }
    pullRequests(headRefName:$branch, states:[OPEN], first:1) {
      totalCount nodes { number headRefName headRefOid headRepository { nameWithOwner } reviewDecision }
    }
  }
}`

function evidence(stdout: string, repo: string, branch: string, commit: string): Delivery {
  const { data, errors } = JSON.parse(stdout)
  const remote = data?.repository
  if (errors || remote?.nameWithOwner?.toLowerCase() !== repo.toLowerCase()) return {}
  const { ref, pullRequests } = remote
  if (ref === null) return { pushed: false }
  // A different tip might contain this commit, or might be on a different line of history.
  if (ref?.prefix !== 'refs/heads/' || ref.name !== branch || ref.target?.oid !== commit) return {}
  const result: Delivery = { pushed: true }
  const rollup = ref.target.statusCheckRollup
  if (rollup === null) result.ci = 'none'
  else if (['SUCCESS', 'FAILURE', 'ERROR', 'PENDING', 'EXPECTED'].includes(rollup?.state)) result.ci = ciOf([{ state: rollup.state }])
  const nodes = pullRequests?.nodes
  if (pullRequests?.totalCount !== 1 || !Array.isArray(nodes) || nodes.length !== 1) return result
  const [pr] = nodes
  if (pr?.headRefName === branch && pr.headRefOid === commit &&
      pr.headRepository?.nameWithOwner === remote.nameWithOwner && Number.isSafeInteger(pr.number) && pr.number > 0) {
    result.pr = pr.number
    if (['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(pr.reviewDecision)) result.review = pr.reviewDecision
  }
  return result
}

async function read(cwd: string, signal: AbortSignal): Promise<Delivery> {
  if (await checkFolder(cwd) !== 'folder' || signal.aborted || !await insideGitCheckout(cwd)) return {}
  signal.throwIfAborted()
  const file = await gitPath()
  // Even a partial clone must answer from disk. Only gh may contact a server.
  const env = { ...gitEnv(process.env), GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_NO_REPLACE_OBJECTS: '1' }
  async function git(...args: string[]) {
    signal.throwIfAborted()
    return exec(file, ['--no-pager', '-c', 'core.fsmonitor=false', ...args], {
      cwd, env, signal, windowsHide: true, timeout: 1500, killSignal: 'SIGKILL', maxBuffer: 16 * 1024,
    }).then(({ stdout }) => stdout.replace(/\r?\n$/, ''), () => '')
  }
  async function snapshot() {
    const [ref, commit, origin] = await Promise.all([
      git('symbolic-ref', '--quiet', 'HEAD'), git('rev-parse', '--verify', 'HEAD^{commit}'), git('remote', 'get-url', 'origin'),
    ])
    const branch = /^refs\/heads\/([\p{L}\p{N}._/-]+)$/u.exec(ref)?.[1]
    const local: Delivery = {}
    if (plausibleBranchName(branch)) local.branch = branch
    if (/^[a-f0-9]{40}$/.test(commit)) local.commit = commit
    return { local, repo: githubRepository(origin) }
  }

  const { local, repo } = await snapshot()
  const { branch, commit } = local
  if (!repo || !branch || !commit || signal.aborted) return local
  const [owner, name] = repo.split('/')
  try {
    const gh = await ghPath()
    signal.throwIfAborted()
    const { stdout } = await exec(gh, ['api', '--hostname', 'github.com', 'graphql', '-f', `query=${query}`,
      '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `ref=refs/heads/${branch}`, '-f', `branch=${branch}`], {
      env: { ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
      signal, windowsHide: true, timeout: 4000, killSignal: 'SIGKILL', maxBuffer: 32 * 1024,
    })
    // A checkout or a new commit while GitHub answered makes this evidence stale.
    const now = await snapshot()
    if (now.repo !== repo || now.local.branch !== branch || now.local.commit !== commit) return {}
    return { ...local, ...evidence(stdout, repo, branch, commit) }
  } catch {
    // Neither a program's error nor an abort reason is safe to pass on.
    return local
  }
}

/** The owning daemon supplies a registered session's local folder. */
export async function checkDelivery(cwd: string, signal: AbortSignal): Promise<Delivery> {
  if (signal.aborted || !validProjectPath(cwd)) return {}
  // Folder and program lookups can outlive the subprocess timeouts.
  const until = AbortSignal.any([signal, AbortSignal.timeout(5500)])
  const stopped = new Promise<Delivery>(resolve => until.addEventListener('abort', () => resolve({}), { once: true }))
  return Promise.race([read(cwd, until).catch(() => ({})), stopped])
}
