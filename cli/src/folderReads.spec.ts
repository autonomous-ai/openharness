/**
 * On Windows the services run in the core's process, and a synchronous call on an agent's folder whose computer does
 * not answer holds the core's event loop for about 43 s (lib/folderCheck.ts). The files below ask the folder check
 * (`checkFolder`, `checkFolderAgain`, `folderNotAnswering`, `folders.*`) before they touch a folder, and every
 * synchronous fs or child_process call left in them is listed here with why it may block. A new one fails this test:
 * ask the folder check first, then list the call with its reason. A call removed is removed from its list.
 *
 * Its limits: an asynchronous call (`stat`, `execFile('git', …)`) holds a pool thread, not the loop, and whether one
 * was asked first is a question of flow no source scan answers; a call through another name (`const s = statSync`)
 * or one handed by its name (`.map(statSync)`) is not seen. lib/folderCheck.ts is the check itself and is not read.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

const SRC = __dirname

const BLOCKING = new Set([
  'statSync', 'existsSync', 'realpathSync', 'lstatSync', 'readFileSync', 'readdirSync', 'openSync', 'readSync',
  'accessSync', 'spawnSync', 'execSync', 'execFileSync',
])

type Reviewed = [call: string, reason: string]

/** One entry per call site, in no order. */
const GUARDED: Record<string, Reviewed[]> = {
  'core/agents/adopt.ts': [],
  'core/agents/create.ts': [
    ['statSync', 'isFolder of the OpenClaw folder, after folderNotAnswering(openclawLocal)'],
    ['statSync', 'the workspace identity, after folderNotAnswering(cwd)'],
    ['realpathSync', 'the workspace identity, after folderNotAnswering(cwd)'],
    ['statSync', 'whether cwd is a folder, after folderNotAnswering(cwd)'],
  ],
  'core/agents/externalInspect.ts': [],
  'core/agents/externalPreflight.ts': [],
  'core/agents/externalResume.ts': [],
  'core/agents/fork.ts': [
    ['statSync', 'whether the source folder is one, after folderNotAnswering(source.cwd)'],
  ],
  'core/agents/heldLaunches.ts': [],
  'core/agents/launches.ts': [],
  'core/agents/lifecycle.ts': [
    ['existsSync', "placeOnDefault, a stopped conversation's file, after folderNotAnswering(dirname(path))"],
    ['existsSync', "placeOnDefault, its place under System default's home, after folderNotAnswering(to)"],
  ],
  'core/agents/restart.ts': [],
  'core/agents/restartHome.ts': [
    ['realpathSync', 'the folder a home names, each home after folderNotAnswering(home)'],
  ],
  'core/agents/restoreLaunch.ts': [],
  'core/agents/retarget.ts': [],
  'core/main.ts': [
    ['readFileSync', 'the machine name file in the Harness home, not an agent folder'],
    ['readFileSync', 'the machine name file in the Harness home, not an agent folder'],
    ['openSync', 'the daemon log in the Harness home, not an agent folder'],
    ['existsSync', "Hermes's system folder, not an agent folder"],
  ],
  'core/terminals/open.ts': [],
  'core/wifiAgents.ts': [
    ['realpathSync', 'off Windows only, where a share that does not answer fails fast; Windows reads folders.canonical'],
  ],
  'engines/claude/lists.ts': [],
  'engines/claude/runtimeProfile.ts': [],
  'engines/discoveries.ts': [],
  'engines/kit/projectFolder.ts': [
    ['realpathSync', "projectMatches, on a folder lib/cwdRepair.ts or lib/registry.ts (folders.answered) has checked"],
    ['readSync', "a transcript in the engine's home, not an agent folder"],
  ],
  'lib/agentHandoff.ts': [
    ['realpathSync', 'dotGitAbove, from repoState in prepare, after checkFolderAgain(cwd)'],
    ['lstatSync', 'dotGitAbove, from repoState in prepare, after checkFolderAgain(cwd)'],
    ['statSync', 'isDirectory, after checkFolderAgain(cwd)'],
    ['realpathSync', "sameFolder, the fork parent's folder against cwd, after checkFolderAgain on each"],
    ['realpathSync', "sameFolder, the fork parent's folder against cwd, after checkFolderAgain on each"],
  ],
  'lib/agentProject.ts': [],
  'lib/branchNaming.ts': [],
  'lib/cwdRepair.ts': [],
  'lib/fsBrowse.ts': [],
  'lib/gitProject.ts': [],
  'lib/gitPullRequest.ts': [],
  'lib/handoffGit.ts': [],
  'lib/harnessTelemetry.ts': [],
  'lib/mediaPreview.ts': [],
  'lib/pathContainment.ts': [],
  'lib/projectPreview.ts': [],
  'lib/registry.ts': [
    ['existsSync', "checkTranscriptPath, a transcript in the engine's home, not an agent folder"],
    ['realpathSync', "checkTranscriptPath, a transcript's folder in the engine's home, not an agent folder"],
    ['realpathSync', "checkTranscriptPath, a transcript in the engine's home, not an agent folder"],
    ['realpathSync', "checkTranscriptPath, a transcript root in the engine's home, not an agent folder"],
    ['statSync', "checkTranscriptPath, a transcript in the engine's home, not an agent folder"],
    ['existsSync', 'the own-modes marker in the Harness home, not an agent folder'],
    ['existsSync', 'the registry file in the Harness home, not an agent folder'],
    ['existsSync', "a held row's transcript in the engine's home, not an agent folder"],
  ],
  'lib/purgeAgentService.ts': [
    ['lstatSync', "a session data file in the engine's home, not an agent folder"],
    ['realpathSync', "a session data file in the engine's home, not an agent folder"],
    ['existsSync', "the transcript in the engine's home, not an agent folder"],
    ['existsSync', "the reviewed missing transcript in the engine's home, not an agent folder"],
    ['existsSync', "restOf, Antigravity's conversation folder above a transcript proven in the engine's home, not an agent folder"],
    ['realpathSync', 'blocksFolder, only while a worktree deletion runs, on a folder its review read'],
  ],
  'lib/restoreAgents.ts': [],
  'lib/resumeAgentService.ts': [],
  'lib/sessionGitContext.ts': [],
  'lib/workspaceCheck.ts': [
    ['statSync', 'workspaceMissing; each caller asks folderNotAnswering(cwd) first'],
  ],
  'lib/worktreeDeletion.ts': [],
  'orchestrator/artifacts.ts': [],
  'orchestrator/service.ts': [
    ['readdirSync', "the orchestrator's state folder in the Harness home, not an agent folder"],
    ['readdirSync', "the orchestrator's state folder in the Harness home, not an agent folder"],
    ['existsSync', "a project's state file in the Harness home, not an agent folder"],
    ['existsSync', 'the project root, after checkFolderAgain(spec.cwd)'],
  ],
  'scm/gitScmProject.ts': [],
  'scm/scmProjects.ts': [],
  'scm/types.ts': [],
  'services/sessionMigrate.ts': [
    ['statSync', 'isFolder, after checkFolderAgain(cwd)'],
  ],
  'services/shell.ts': [],
  'services/viewers.ts': [],
  'services/workspaces.ts': [],
}

/** The blocking calls a file makes, by name: `statSync(…)`, `fs.statSync(…)`, `realpathSync.native(…)`. */
function blockingCalls(file: string): string[] {
  const path = join(SRC, file)
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      let callee = node.expression
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'native') callee = callee.expression
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null
      if (name && BLOCKING.has(name)) found.push(name)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

const tally = (calls: string[]): Map<string, number> =>
  calls.reduce((counts, call) => counts.set(call, (counts.get(call) ?? 0) + 1), new Map<string, number>())

it('no file that asks the folder check makes a synchronous fs or child_process call nobody reviewed', () => {
  const findings: string[] = []
  for (const [file, reviewed] of Object.entries(GUARDED)) {
    const made = tally(blockingCalls(file))
    const listed = tally(reviewed.map(([call]) => call))
    for (const call of new Set([...made.keys(), ...listed.keys()])) {
      const m = made.get(call) ?? 0, l = listed.get(call) ?? 0
      if (m > l) findings.push(`${file} calls ${call} ${m} time(s), ${l} reviewed: ask lib/folderCheck.ts first (checkFolder, checkFolderAgain, folderNotAnswering), then list the call in folderReads.spec.ts with its reason`)
      if (m < l) findings.push(`${file} calls ${call} ${m} time(s), ${l} listed: remove the entries of the calls that are gone from folderReads.spec.ts`)
    }
  }
  expect(findings).toEqual([])
})
