import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

/**
 * The test filters the Windows runners give vitest, cli/-relative as windows.yml passes them: scripts/ci-plan.py's
 * WINDOWS_SPECS, the one list. windows.yml lists none itself, as GitHub reads it from the merge commit and the job
 * runs the head's code (#4939); its step runs ci-plan.py's list, so a workflow that stopped doing so throws here. The
 * planner runs only in Python's isolated mode (`-I`), so a step that dropped it throws too.
 */
export function windowsRunnerSpecs(): string[] {
  const workflow = readFileSync(join(ROOT, '.github', 'workflows', 'windows.yml'), 'utf8')
  if (!/^ +\$paths = @\(python -I -c "[^"]*\bWINDOWS_SPECS\b[^"]*" \.\.\/scripts\/ci-plan\.py /m.test(workflow)) {
    throw new Error('windows.yml no longer runs the spec list in scripts/ci-plan.py')
  }
  // Up to the `)` that opens a line, so a Windows runner's CRLF checkout (core.autocrlf) reads the same.
  const tuple = readFileSync(join(ROOT, 'scripts', 'ci-plan.py'), 'utf8').match(/^WINDOWS_SPECS = \(([\s\S]*?)^\)/m)?.[1] ?? ''
  const specs = [...tuple.matchAll(/"([^"]+)"/g)].map((found) => found[1].startsWith('cli/') ? found[1].slice(4) : `../${found[1]}`)
  if (specs.length === 0) throw new Error('scripts/ci-plan.py has no WINDOWS_SPECS tuple')
  return specs
}
