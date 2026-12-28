import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { windowsRunnerSpecs } from '../testing/windowsRunnerSpecs.js'

const workflows = join(process.cwd(), '..', '.github', 'workflows')
const read = (name: string) => readFileSync(join(workflows, name), 'utf8')
const job = (text: string, id: string) => text.match(new RegExp(`\n  ${id}:\n([\\s\\S]*?)(?=\n  [\\w-]+:\n|$)`))?.[1] ?? ''
const stepNamed = (text: string, name: string) =>
  text.match(new RegExp(`\n( +)- name: ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n([\\s\\S]*?)(?=\n\\1- |\n  [\\w-]+:\n|$)`))?.[2] ?? ''
// The legs job's script as the runner runs it: bash, X64_ONLY from the call's input (empty on a by-hand run).
const legsFor = (value: string): { arch: string; timeout: number }[] => {
  const block = `${job(read('windows.yml'), 'legs')}\n`.match(/\n( +)run: \|\n((?:\1 [^\n]*\n|\n)*)/)
  const script = (block?.[2] ?? '').replace(new RegExp(`^${block?.[1] ?? ''}  `, 'gm'), '')
  const dir = mkdtempSync(join(tmpdir(), 'windows-legs-'))
  try {
    const output = join(dir, 'output')
    execFileSync('bash', ['-c', script], { env: { PATH: process.env.PATH, X64_ONLY: value, GITHUB_OUTPUT: output } })
    return JSON.parse(readFileSync(output, 'utf8').match(/^include=(.*)$/m)?.[1] ?? 'null')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('the Windows release workflows', () => {
  it('lets the release call the Windows PTY workflow for a payload stamped with the CLI version', () => {
    const pty = read('windows.yml')
    expect(pty).toMatch(/workflow_call:\n\s+inputs:\n\s+version:/)
    expect(pty).toContain('HARNESS_PTY_VERSION: ${{ inputs.version }}')
    expect(pty).toContain("if: ${{ !inputs.release }}")
    for (const file of ['harness-pty.exe', 'harness-launch.exe', 'harness.exe', 'conpty.dll', 'OpenConsole.exe', 'harness-serial.exe']) expect(pty).toContain(file)
    expect(pty).toContain('src/scripts/installPs1.spec.ts')
    // The target-specific build is not where installPs1.spec.ts looks by default (pty/target/<profile>/).
    expect(pty).toContain('HARNESS_EXE_BIN:')
  })

  it('runs the rollover and payload-install specs against two real builds of the host', () => {
    const pty = read('windows.yml')
    // The previous build: a numeric version, as an install's folder under runtime\pty\ is named.
    expect(pty).toMatch(/- name: Build the previous host\n\s+if: \$\{\{ !inputs\.release \}\}\n[\s\S]*?HARNESS_PTY_VERSION: '0\.0\.1'\n/)
    expect(pty).toContain('HARNESS_PTY_BIN_PREV: ${{ github.workspace }}\\pty\\target\\${{ matrix.target }}\\previous\\harness-pty.exe')
    // The Rust two-build test runs on that build too: without HARNESS_PTY_BIN_OLD it returns at once.
    expect(pty).toMatch(/- name: 'Rust: two versions side by side'\n\s+if: \$\{\{ !inputs\.release \}\}\n[\s\S]*?HARNESS_PTY_BIN_OLD: \$\{\{ github\.workspace \}\}\\pty\\target\\\$\{\{ matrix\.target \}\}\\previous\\harness-pty\.exe\n\s+run: cargo test --locked --target \$\{\{ matrix\.target \}\} --test control two_versions_serve_side_by_side -- --nocapture\n/)
    for (const spec of ['src/lib/hostMove/hostMove.real.spec.ts', 'src/lib/ptyHost/drain.spec.ts', 'src/lib/windows/ptyInstall.windows.real.spec.ts']) expect(pty).toContain(spec)
    // The PowerShell that installPs1.spec.ts makes its library calls in has a spec of its own, for Windows only, and PR CI
    // runs no Windows: it runs here, in the same step, which runs REAL_BUILD_SPECS.
    expect(pty).toContain("          $paths = $env:REAL_BUILD_SPECS -split ' '\n")
    expect(pty.match(/^ +REAL_BUILD_SPECS: (.+)$/m)?.[1].split(' ')).toEqual(expect.arrayContaining(['src/scripts/installPs1.spec.ts', 'src/testing/windowsPowerShell.spec.ts']))
  })

  // Vitest takes each name as a filter, so a spec that was deleted or renamed matches nothing and fails nothing.
  it('names only specs and folders that exist in its Windows spec list', () => {
    expect(windowsRunnerSpecs().filter((path) => !existsSync(join(process.cwd(), path)))).toEqual([])
  })

  // With every step run the arm64 job takes about 43 minutes and the x64 job 16 (2026-11-14). One limit of 40 for both
  // cancelled arm64 in its last test step, and the install job was skipped (run 43565271777). The job's name lists the
  // matrix without the limit, so the jobs keep the names they had.
  it('gives each architecture of the Windows PTY job its own time limit', () => {
    const pty = job(read('windows.yml'), 'windows-pty')
    expect(legsFor('false').map((row) => [row.arch, String(row.timeout)])).toStrictEqual([['x64', '40'], ['arm64', '60']])
    expect(pty.match(/^ {4}timeout-minutes: (.+)$/m)?.[1]).toBe('${{ matrix.timeout }}')
    expect(pty.match(/^ {4}name: (.+)$/m)?.[1]).toBe('windows-pty (${{ matrix.runner }}, ${{ matrix.target }}, ${{ matrix.arch }}, ${{ matrix.artifact }})')
  })

  // ci.yml's windows-e2e asks for x64 alone unless a Windows-only file changed (scripts/ci-plan.py).
  it('runs arm64 unless its caller asks for x64 alone; by hand and for the release, both', () => {
    const pty = read('windows.yml')
    expect(pty).toMatch(/workflow_call:\n\s+inputs:[\s\S]*?\n\s+x64_only:\n[\s\S]*?type: boolean[\s\S]*?default: false/)
    expect(pty.match(/workflow_dispatch:\n([\s\S]*?)\n  workflow_call:/)?.[1]).not.toContain('x64_only')
    for (const id of ['windows-pty', 'install']) expect(job(pty, id)).toContain('include: ${{ fromJSON(needs.legs.outputs.include) }}')
    // The rows carry every field now, so the install job names the ones it was named by before.
    expect(job(pty, 'install').match(/^ {4}name: (.+)$/m)?.[1]).toBe('install (${{ matrix.runner }}, ${{ matrix.arch }}, ${{ matrix.artifact }})')
  })

  it("hands the matrices x64 alone when x64_only is 'true', else both rows", () => {
    expect(legsFor('true').map((row) => row.arch)).toEqual(['x64'])
    expect(legsFor('false').map((row) => row.arch)).toEqual(['x64', 'arm64'])
    expect(legsFor('').map((row) => row.arch)).toEqual(['x64', 'arm64'])
  })

  it("checks out the head CI tested: the pull request's, else the run's commit", () => {
    // The steps are written once and named in the other job.
    expect(read('windows.yml')).toMatch(/- &checkout\n(?: {8}.*\n)*? {8}uses: actions\/checkout@v7\n(?: {8}.*\n)*? {8}with: &checkout-of\n {10}ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}\n/)
    for (const id of ['windows-pty', 'install']) expect(job(read('windows.yml'), id)).toMatch(/\n {4}steps:\n(?: +#.*\n)*(?: {6}- \*checkout\n| {6}- &checkout\n)/)
  })

  it("leaves the lock to its caller, so one pull request event never cancels another's run", () => {
    expect(read('windows.yml')).not.toMatch(/^concurrency:/m)
  })

  it('tries the public firmware download three times and blames the download, not the change', () => {
    const step = stepNamed(read('windows.yml'), "'Flasher: without a board'")
    for (const text of ['cannot read the release manifest', 'download failed', '3', "the CDN or the release download failed, not this pull request's code"]) expect(step).toContain(text)
    // Each way flash-circle.ps1 says the download failed: the manifest, the image, or an image that is not the one the
    // manifest names (a CDN mid-publish). PowerShell's -match ignores case. Any other failure is the flasher's, at once.
    const retried = new RegExp(step.match(/\$said -notmatch '([^']+)'\) \{ throw "--no-flash exited/)?.[1] ?? '^$', 'i')
    for (const said of [
      'error: cannot read the release manifest (network? bucket?)',
      'error: download failed',
      'error: firmware sha256 mismatch (expected 1a, got 2b) - refusing to flash',
      'error: firmware size mismatch (expected 1, got 2)',
    ]) expect(retried.test(said), said).toBe(true)
    expect(retried.test("error: --port NUL is not a serial port")).toBe(false)
  })

  // The payload and the install logs serve this run and its re-runs: the repository's default would keep them 90 days.
  it('keeps its artifacts for a week', () => {
    const uploads = [...read('windows.yml').matchAll(/- uses: actions\/upload-artifact@v4\n((?: {8}[^\n]*\n)*)/g)].map((found) => found[1])
    expect(uploads).toHaveLength(2)
    for (const upload of uploads) expect(upload).toMatch(/^ {10}retention-days: 7$/m)
  })

  it('publishes the Windows bits to staging, and to production only when a dispatch asks', () => {
    const release = read('release.yml')
    expect(release).toContain('uses: ./.github/workflows/windows.yml')
    expect(release).toContain('staging_prefix=')
    expect(release).toContain('METADATA_PATH="$STAGING_PREFIX/pty/metadata.json"')
    // The zips under the staging prefix too, where promote-pty-payload.sh finds them through the staging manifest, and
    // a dry run's under harness/staging-dry-run, so it never takes a real version's immutable harness/pty/<version>/.
    expect(release).toContain('OBJECT_PREFIX="$STAGING_PREFIX" METADATA_PATH="$STAGING_PREFIX/pty/metadata.json" bash cli/scripts/publish-pty-payload.sh')
    expect(release).toMatch(/staging=harness\/staging; else staging=harness\/staging-dry-run; fi/)
    // The terminal host reaches production only through a dispatch that asks for it, never on a tag: pushing vX.Y.Z_cli
    // publishes the CLI, and the host — a binary in every Windows pane — waits for the owner's staging E2E. It needs
    // no build job: promote-pty-payload.sh re-checks every zip's sha256 and size itself, so a version released earlier
    // can be promoted without republishing bytes the bucket holds as immutable.
    expect(release).toMatch(/promote_pty:\n\s+description:[\s\S]*?\n\s+type: boolean\n\s+default: false/)
    expect(release).toMatch(/promote-pty:\n\s+needs: \[version, pty-signatures\]\n\s+if: >-\n\s+inputs\.promote_pty &&\n\s+needs\.version\.outputs\.metadata_path == 'harness\/cli\/metadata\.json'/)
    // Only zips whose every file Windows' own check found signed (2026-11-04 to 11-09 production named an unsigned
    // host, and Smart App Control blocked Harness's own start): the Windows job's list is the promote's input.
    expect(release).toMatch(/pty-signatures:\n\s+needs: \[version\]\n\s+if: >-\n\s+inputs\.promote_pty &&\n\s+needs\.version\.outputs\.metadata_path == 'harness\/cli\/metadata\.json'\n\s+runs-on: windows-latest/)
    expect(release).toContain('powershell.exe -NoProfile -ExecutionPolicy Bypass -File cli\\scripts\\windows-ci\\check-pty-signatures.ps1')
    expect(release).toContain('PTY_SIGNED_ZIPS: ${{ needs.pty-signatures.outputs.signed_zips }}')
    expect(release).toContain('signed_zips: ${{ steps.check.outputs.signed_zips }}')
    // A promote-only dispatch builds nothing: the bytes are already published, and the bucket refuses a republish.
    expect(release).toMatch(/publish:\n\s+needs: \[version, preflight, process-images\]\n(?:\s+#[^\n]*\n)*\s+if: \$\{\{ !inputs\.promote_pty \}\}/)
    expect(release).toMatch(/pty-build:\n\s+needs: version\n\s+if: \$\{\{ !inputs\.promote_pty \}\}/)
    expect(release).toContain('bash cli/scripts/promote-pty-payload.sh')
    expect(release).toMatch(/windows-staging:\n\s+needs: \[version, preflight, publish, pty-build, pty-sign\]/)
    expect(release).toMatch(/github-release:\n\s+needs: \[version, publish\]/)
    expect(release).toMatch(/publish:\n\s+needs: \[version, preflight, process-images\]/)
    expect(release).not.toMatch(/METADATA_PATH=harness\/pty\/metadata\.json/)
    // The production installer goes up only in promote-pty, after the host it installs, and only for the live CLI's
    // version: never on a tag push.
    const promote = release.match(/\n  promote-pty:\n[\s\S]*?(?=\n  [a-z][a-z-]*:\n)/)?.[0] ?? ''
    expect(release.split('bash cli/scripts/upload-install-ps1.sh --production')).toHaveLength(2)
    expect(promote).toContain('bash cli/scripts/upload-install-ps1.sh --production')
    expect(promote.indexOf('upload-install-ps1.sh --production')).toBeGreaterThan(promote.indexOf('bash cli/scripts/promote-pty-payload.sh'))
    expect(promote).toContain('if [ "$live" != "$VERSION" ]; then')
    expect(promote).toContain('cmp cli/scripts/install.ps1 "$RUNNER_TEMP/install.ps1"')
  })

  it('checks inbox.mjs as it checks cli.js, after the publish and in staging, and lists it', () => {
    const release = read('release.yml')
    expect(stepNamed(release, 'Verify the published release the way a daemon would')).toContain('["inbox", "inbox.mjs"]')
    const staging = stepNamed(release, 'Read staging back the way install.ps1 will')
    expect(staging).toContain('cli.inbox')
    expect(staging).toContain('served inbox bytes differ')
    // As the post-publish check compares it: a manifest's digest in capitals is the same digest.
    expect(staging).toContain('digest("hex") !== String(inbox.sha256).toLowerCase()')
    expect(release).toContain('| \\`inbox.mjs\\` | [download](${base}/inbox.mjs) |')
  })

  it('lets the Node runtime workflow write only a runtime manifest, and fail plainly when the read-back is not served', () => {
    const node = read('release-node-runtime-windows.yml')
    // Final review R3-4: never the fleet's harness/cli/metadata.json, whatever is typed into the dispatch.
    expect(node).toContain('[[ "$METADATA_PATH" =~ ^harness/(staging[a-z0-9-]*/)?runtime/metadata\\.json$ ]]')
    // Carried B1.11: a 404 failed as "served bytes differ"; it now says what the fetch answered.
    expect(node).toMatch(/if \(!response\.ok\) throw new Error\(`\$\{key\}: GET \$\{entry\.url\} -> \$\{response\.status\}`\)/)
  })

  it('keeps the Windows desktop test matrix and adds a staging-only release mode with native package proof', () => {
    const desktop = read('windows-desktop.yml')
    expect(desktop).toMatch(/workflow_dispatch:\n\s+inputs:\n[\s\S]*?\s+release:\n/)
    expect(desktop).toMatch(/\n  mode:\n/)
    expect(desktop).toMatch(/\n  build-test:\n    needs: mode\n    if: \$\{\{ needs\.mode\.outputs\.release != 'true' \}\}\n/)
    expect(desktop).toMatch(/\n  release-build:\n    needs: mode\n    if: \$\{\{ needs\.mode\.outputs\.release == 'true' \}\}\n/)
    expect(desktop).toMatch(/\n  release-staging:\n    needs: \[mode, release-build\]\n/)
    expect(desktop).toContain('cancel-in-progress: "${{ !inputs.release }}"')
    expect(desktop).toContain('C4.7 package smoke')
    expect(desktop).toContain('pwsh desktop/scripts/package-windows.ps1')
    expect(desktop).toContain('tar.exe')
    expect(desktop).toContain('harness_pipe_io.dll')
    expect(desktop).toContain('--build-name ${{ env.VERSION }}')
    expect(desktop).toContain('--dart-define=HARNESS_STAGING=true')
    expect(desktop).not.toContain('HARNESS_INSTALL_PS1_URL')
    expect(desktop).not.toContain('DESKTOP_UPDATE_METADATA_URL=')
    expect(desktop).toContain('bash desktop/scripts/publish-desktop-windows-staging.sh')
    expect(desktop).toContain('DRY_RUN=1 DRY_RUN_OUT=.dry-run bash desktop/scripts/publish-desktop-windows-staging.sh')
    expect(desktop).toContain('STAGING_PREFIX: harness/staging')
    expect(desktop).not.toMatch(/harness\/desktop\/metadata\.json/)
    for (const existing of ['cargo test --locked --lib desktop', 'desktop_install', 'flutter test --no-pub', 'windows_test_baseline.py', 'windows_pipe_test.dart', 'windows_runner_test.dart']) {
      expect(desktop).toContain(existing)
    }
  })

  it('runs the Windows desktop workflow on demand only', () => {
    const desktop = read('windows-desktop.yml')
    expect(desktop).toMatch(/^on:\n(?:\s+#[^\n]*\n)*\s+workflow_dispatch:/m)
    expect(desktop).not.toMatch(/^\s+push:/m)
    expect(desktop).not.toContain('feat/windows-desktop')
    expect(desktop).not.toContain('TEMPORARY')
    expect(desktop).not.toContain('head_commit')
  })

  it('runs the Windows PTY workflow on demand or from the release only, with no branch-only workflow left', () => {
    const pty = read('windows.yml')
    expect(pty).not.toMatch(/^\s+push:/m)
    expect(pty).not.toContain('TEMPORARY')
    expect(pty).not.toMatch(/feat\/windows-/)
    expect(existsSync(join(workflows, 'windows-cli-staging-c.yml'))).toBe(false)
  })

  // Installer spec §2.4 and §4.2.
  it('tests harness-install.exe on both runners and publishes a staging one with the staging zips', () => {
    const desktop = read('windows-desktop.yml')
    expect(desktop).toMatch(/- name: harness-install\.exe tests\n\s+working-directory: installer\n\s+run: \|\n\s+cargo test --locked\n/)
    expect(desktop).toContain('HARNESS_INSTALL_BIN: ${{ github.workspace }}\\installer\\target\\debug\\harness-install.exe')
    expect(desktop).toContain('HARNESS_INSTALL_BASE: https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/staging/')
    expect(desktop).toContain('windows-arm64.zip" .zips/harness-install.exe')
    expect(desktop).toContain("'tim-windows-installer': 'harness-install.exe'")
    expect(desktop).not.toContain("'desktop-windows-")
  })

  // A staging build's updater reads tim-windows-* and installs only Tim.exe and Tim.ico at the zip's root.
  it('checks the staging package has Tim\'s launcher and icon at its root', () => {
    const desktop = read('windows-desktop.yml')
    expect(desktop).toContain("foreach ($name in @('Tim.exe','Tim.ico','current',")
    expect(desktop).toContain("@{ from = $launcher; to = 'Tim.exe' }")
    expect(desktop).toContain("@{ from = $icon; to = 'Tim.ico' }")
    expect(desktop).not.toMatch(/'Harness\.(exe|ico)'/)
  })

  // Installer spec §2.2: every desktop release ships Windows from the same manifest write.
  it('builds Windows in the desktop release and publishes it with the other platforms', () => {
    const release = read('release-desktop.yml')
    const job = (name: string) => release.match(new RegExp(`\n  ${name}:\n([\\s\\S]*?)(?=\n  [\\w-]+:\n|$)`))?.[1] ?? ''
    const build = job('build-windows')
    expect(build).toContain('{ runner: windows-latest, arch: x64, target: x86_64-pc-windows-msvc }')
    expect(build).toContain('{ runner: windows-11-arm, arch: arm64, target: aarch64-pc-windows-msvc }')
    expect(build).toContain("if: needs.preflight.outputs.reused != 'true'")
    expect(build).toContain('flutter build windows --release --build-name $env:VERSION')
    expect(build).not.toContain('HARNESS_STAGING')
    expect(build).toContain('HARNESS_INSTALL_BASE: https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/\n')
    expect(build).toContain("if: matrix.arch == 'x64' && needs.windows-installer.outputs.keep != 'true'\n")
    expect(build).not.toContain('gcloud')
    expect(job('upload-windows')).toContain('bash desktop/scripts/upload-desktop-windows.sh "$VERSION" windows-release\n')
    expect(release).toMatch(/publish:\n\s+needs: \[version, preflight, build-macos, sign-macos, upload-macos, build-linux, sign-linux, upload-linux, windows-installer, build-windows, sign-windows, upload-windows\]/)
    expect(release).toContain("needs.upload-linux.result == 'success' && needs.upload-windows.result == 'success'")
    expect(release).toMatch(/candidate:\n\s+needs: \[version, sign-macos, upload-macos, sign-linux, upload-linux, windows-installer, build-windows, sign-windows, upload-windows\]/)
    expect(release).toMatch(/cleanup:\n\s+needs: \[version, preflight, build-macos, sign-macos, upload-macos, build-linux, sign-linux, upload-linux, build-windows, upload-windows, candidate, publish\]/)
    expect(release).toContain('[Tim-install.exe](${base}/Tim-install.exe)')
  })

  // docs/windows-code-signing.md: one x64 signing job per release (Artifact Signing does not run on Windows Arm), off
  // until WINDOWS_SIGNING is `required`, and then nothing Windows publishes without it.
  it('signs the Windows files of both releases before they publish, once signing is required', () => {
    const job = (workflow: string, name: string) => workflow.match(new RegExp(`\n  ${name}:\n([\\s\\S]*?)(?=\n  [\\w-]+:\n|$)`))?.[1] ?? ''
    const gate = (signing: string) =>
      `(needs.${signing}.result == 'success' || (needs.${signing}.result == 'skipped' && vars.WINDOWS_SIGNING != 'required'))`
    for (const [file, signing, needs, next] of [
      // windows-installer says whether there is an installer to sign (#6348).
      ['release-desktop.yml', 'sign-windows', 'build-windows, windows-installer', 'upload-windows'],
      ['release.yml', 'pty-sign', 'pty-build', 'windows-staging'],
    ]) {
      const workflow = read(file)
      const sign = job(workflow, signing)
      expect(sign).toContain(`needs: [version, ${needs}]`)
      expect(sign).toContain("if: vars.WINDOWS_SIGNING == 'required'")
      expect(sign).toContain('runs-on: windows-latest')
      expect(sign).toContain('environment: release')
      expect(sign).toContain('uses: ./.github/actions/windows-signing')
      expect(sign.match(/overwrite: true/g)).toHaveLength(2)
      expect(job(workflow, next)).toContain(gate(signing))
    }
    // A skipped sign-windows is an ancestor of `candidate`: an implicit success() there would skip every candidate
    // prepared while signing is off.
    expect(job(read('release-desktop.yml'), 'candidate')).toContain(
      "if: ${{ !cancelled() && inputs.prepare_only && needs.version.result == 'success' && needs.upload-macos.result == 'success' && needs.upload-linux.result == 'success' && needs.upload-windows.result == 'success' }}",
    )
    const action = readFileSync(join(workflows, '..', 'actions', 'windows-signing', 'action.yml'), 'utf8')
    expect(action).toContain('uses: azure/login@v3')
    expect(action).toContain('uses: azure/artifact-signing-action@v2')
    expect(action).toContain('timestamp-rfc3161: http://timestamp.acs.microsoft.com')
    expect(action).not.toMatch(/client-secret|azure-password/)
  })

  // The Desktop updater (desktop/lib/update/update_signature.dart) installs a Windows version folder only when its
  // signed catalog lists every file: data/app.so, the Dart code, has no Authenticode signature of its own.
  it('signs a file catalog of each Desktop version folder, after its programs, and checks it', () => {
    const sign = read('release-desktop.yml').match(/\n  sign-windows:\n([\s\S]*?)(?=\n  [\w-]+:\n|$)/)?.[1] ?? ''
    const at = (text: string) => sign.indexOf(text)
    expect(sign.match(/uses: \.\/\.github\/actions\/windows-signing/g)).toHaveLength(2)
    expect(at('New-FileCatalog -CatalogVersion 2.0')).toBeGreaterThan(at('uses: ./.github/actions/windows-signing'))
    expect(sign).toContain("Join-Path $folder 'harness-desktop.cat'")
    expect(at('Test-FileCatalog')).toBeGreaterThan(at('name: Sign the file catalogs'))
    expect(at('Test-FileCatalog')).toBeLessThan(at('name: Write the signed zips'))
    expect(sign).toContain("-FilesToSkip 'harness-desktop.cat'")
    const action = readFileSync(join(workflows, '..', 'actions', 'windows-signing', 'action.yml'), 'utf8')
    expect(action.match(/\$_\.Extension -in '\.exe', '\.dll', '\.cat'/g)).toHaveLength(2)
  })
})
