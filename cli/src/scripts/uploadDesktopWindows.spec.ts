import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// release-desktop.yml's upload-windows job (installer spec §2.2): the three Windows files, create-only, and the two
// scratch parts publish-desktop-manifest.py merges, each through scripts/gcs_put_once.py (#5382). gcloud is a shim
// bucket that records each call and keeps each object as uploaded-<its name>.
const script = join(process.cwd(), '..', 'desktop', 'scripts', 'upload-desktop-windows.sh')
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const VERSION = '1.3.4'
const SCRATCH = 'harness/desktop/.ci/77-1'
const NAMES = ['Tim-windows-x64.zip', 'Tim-windows-arm64.zip', 'Tim-install.exe']
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

const programs = new Map<string, Buffer>()
/** A stand-in for the Tim-install.exe that version's release built: it says so in its version block. */
function program(version: string) {
  let made = programs.get(version)
  if (!made) {
    const result = spawnSync('python3', ['-I', '-c', `
import importlib.util, sys
spec = importlib.util.spec_from_file_location('fixture', sys.argv[1])
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
sys.stdout.buffer.write(fixture.program(sys.argv[2]))
`, join(process.cwd(), '..', 'scripts', 'desktop_publication_fixture.py'), version])
    expect(result.status, String(result.stderr)).toBe(0)
    programs.set(version, made = result.stdout)
  }
  return made
}

/** The release's three files, with zips in the install shape check-windows-zip.py requires. */
function release(over: { installer?: string | Buffer } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'harness-upload-windows-'))
  dirs.push(root)
  const out = join(root, 'windows-release')
  mkdirSync(out)
  for (const arch of ['x64', 'arm64']) {
    const src = join(root, `src-${arch}`)
    for (const [name, value] of Object.entries({
      'Tim.exe': 'launcher', 'Tim.ico': 'icon', current: `${VERSION}\r\n`,
      [`app/${VERSION}/harness-desktop.exe`]: `app ${arch}`, [`app/${VERSION}/harness_pipe_io.dll`]: `pipe ${arch}`,
    })) {
      mkdirSync(join(src, name, '..'), { recursive: true })
      writeFileSync(join(src, name), value)
    }
    const zip = join(out, `Tim-windows-${arch}.zip`)
    const made = spawnSync('python3', ['-c', 'import shutil, sys; shutil.make_archive(sys.argv[1][:-4], "zip", sys.argv[2])', zip, src], { encoding: 'utf8' })
    expect(made.status, made.stderr).toBe(0)
  }
  writeFileSync(join(out, 'Tim-install.exe'), over.installer ?? program(VERSION))
  const shim = join(root, 'shim')
  mkdirSync(shim)
  writeFileSync(join(shim, 'gcloud'), `#!/bin/sh
printf '%s\\n' "$*" >> "$SHIM_ROOT/gcloud.log"
case "$1 $2 $3" in
  "storage objects describe")
    stored="$SHIM_ROOT/uploaded-$(basename "$4")"
    # SHIM_MODE=exists: another build's bytes are already at every path.
    if [ "$SHIM_MODE" = exists ]; then echo '{"generation": "7", "size": 3}'; exit 0; fi
    [ -f "$stored" ] || { echo "ERROR: (gcloud.storage.objects.describe) $4 not found: 404." >&2; exit 1; }
    echo "{\\"generation\\": \\"1\\", \\"size\\": $(wc -c < "$stored" | tr -d ' ')}" ;;
  "storage cat "*)
    cat "$SHIM_ROOT/uploaded-$(basename "\${3%#*}")" ;;
  "storage cp "*)
    shift 2
    source="$1" target="$2"
    [ ! -f "$SHIM_ROOT/uploaded-$(basename "$target")" ] || { echo 'HTTPError 412: At least one of the pre-conditions you specified did not hold.' >&2; exit 1; }
    cp "$source" "$SHIM_ROOT/uploaded-$(basename "$target")" ;;
  *) exit 91 ;;
esac
`, { mode: 0o755 })
  return { root, out, shim }
}

function run(world: ReturnType<typeof release>, args: string[], env: Record<string, string> = {}) {
  const base = { ...process.env }
  for (const name of ['ARTIFACT_PREFIX', 'SCRATCH_PREFIX', 'CDN_ASSET_BASE_URL', 'SHIM_MODE', 'INSTALLER_KEPT', 'INSTALLER_BUILT', 'FILES_SHA256']) delete base[name]
  return spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: { ...base, PATH: `${world.shim}:${process.env.PATH}`, SHIM_ROOT: world.root, GCS_BUCKET: 's3-autonomous-upgrade-3',
      ARTIFACT_PREFIX: `harness/desktop/${VERSION}`, SCRATCH_PREFIX: SCRATCH, SIGN_RESULT: 'skipped', ...env },
  })
}

/** A sum as a job output carries it: a dot after each character. */
const dotted = (sum: string) => sum.replace(/./g, '$&.')
/** The line sign-windows records: each file's name and sha256, with over's hash in place of the file's own. */
const recorded = (world: ReturnType<typeof release>, over: Record<string, string> = {}) =>
  NAMES.map(name => `${name}=${dotted(over[name] ?? sha(join(world.out, name)))}`).join(' ')

const AGAIN = 'start a new run; a release goes out as the next version'

const calls = (root: string) => existsSync(join(root, 'gcloud.log')) ? readFileSync(join(root, 'gcloud.log'), 'utf8').trim().split('\n') : []
const copies = (root: string) => calls(root).filter(call => call.startsWith('storage cp '))

describe.skipIf(process.platform === 'win32')('upload-desktop-windows.sh', () => {
  it('refuses a bad version, a malformed call, or a destination the version job never makes', () => {
    const w = release()
    for (const args of [['v1.3.4', w.out], ['1.3.4-rc1', w.out], [VERSION], [VERSION, w.out, 'extra'], [VERSION, w.out, '--bridge']]) {
      expect(run(w, args).status, args.join(' ')).toBe(2)
    }
    for (const prefix of ['harness/desktop', 'harness/desktop/1.3.5', 'harness/staging/desktop/1.3.4', 'harness/desktop/1.3.4/../cli', 'harness/desktop-candidates/1-1-short']) {
      const result = run(w, [VERSION, w.out], { ARTIFACT_PREFIX: prefix })
      expect(result.status, prefix).toBe(2)
      expect(result.stderr).toContain('nothing was uploaded')
    }
    expect(run(w, [VERSION, w.out], { SCRATCH_PREFIX: 'harness/desktop/metadata.json' }).status).toBe(2)
    expect(calls(w.root)).toEqual([])
  })

  it('uploads nothing when a zip is not a complete install or the installer is not a program', () => {
    const w = release({ installer: 'not a program' })
    const result = run(w, [VERSION, w.out])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Tim-install.exe is not a Windows program')
    const v = release()
    writeFileSync(join(v.out, 'Tim-windows-arm64.zip'), 'not a zip')
    expect(run(v, [VERSION, v.out]).stderr).toContain('is not a valid install zip')
    expect([...calls(w.root), ...calls(v.root)]).toEqual([])
  })

  // The installer's version is read from the installer, before the first upload (#6365).
  it('uploads nothing when the installer says another release built it, or none', () => {
    const kept = { INSTALLER_KEPT: 'true', INSTALLER_BUILT: '1.3.1' }
    for (const [installer, env, built, why] of [
      [program('1.3.1'), {}, VERSION, "says it is 'harness-install' '1.3.1', not 'harness-install' '1.3.4'"],
      [program(VERSION), kept, '1.3.1', "says it is 'harness-install' '1.3.4', not 'harness-install' '1.3.1'"],
      ['MZ installer bytes', {}, VERSION, 'has 0 version blocks, not one'],
    ] as Array<[string | Buffer, Record<string, string>, string, string]>) {
      const w = release({ installer })
      const result = run(w, [VERSION, w.out], { SIGN_RESULT: 'success', FILES_SHA256: recorded(w), ...env })
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain(`Tim-install.exe: ${why}`)
      expect(result.stderr).toContain(`Tim-install.exe is not the installer ${built} built; nothing was uploaded.`)
      expect(calls(w.root)).toEqual([])
    }
  })

  it('uploads nothing when a file is missing, and says what to do', () => {
    for (const name of NAMES) {
      const w = release()
      const line = recorded(w)
      rmSync(join(w.out, name))
      const result = run(w, [VERSION, w.out], { SIGN_RESULT: 'success', FILES_SHA256: line })
      expect(result.status, name).toBe(1)
      expect(result.stderr).toContain(`${name} is missing; nothing was uploaded: ${AGAIN}`)
      expect(calls(w.root)).toEqual([])
    }
  })

  it('uploads nothing when a zip is Harness-shaped: Tim\'s updater takes only Tim.exe and Tim.ico at its root', () => {
    const w = release()
    const zip = join(w.out, 'Tim-windows-x64.zip')
    const renamed = spawnSync('python3', ['-c', `
import sys, zipfile
src, = sys.argv[1:]
items = [(i, zipfile.ZipFile(src).read(i)) for i in zipfile.ZipFile(src).infolist()]
with zipfile.ZipFile(src, 'w') as out:
    for info, data in items:
        info.filename = info.filename.replace('Tim.', 'Harness.')
        out.writestr(info, data)
`, zip], { encoding: 'utf8' })
    expect(renamed.status, renamed.stderr).toBe(0)
    const result = run(w, [VERSION, w.out])
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/has an unexpected entry 'Harness\.(exe|ico)'/)
    expect(calls(w.root)).toEqual([])
  })

  it('uploads the three files create-only and immutable, then the two parts the publisher expects', () => {
    const w = release()
    const result = run(w, [VERSION, w.out])
    expect(result.status, result.stderr).toBe(0)
    const log = copies(w.root)
    expect(log).toHaveLength(5)
    for (const [index, name] of ['Tim-windows-x64.zip', 'Tim-windows-arm64.zip', 'Tim-install.exe'].entries()) {
      expect(log[index]).toContain('--cache-control=public, max-age=31536000, immutable')
      expect(log[index]).toContain('--if-generation-match=0')
      expect(log[index]).toContain(`gs://s3-autonomous-upgrade-3/harness/desktop/${VERSION}/${name}`)
      expect(readFileSync(join(w.root, `uploaded-${name}`))).toEqual(readFileSync(join(w.out, name)))
    }
    for (const line of log.slice(3)) {
      expect(line).toContain('--cache-control=no-cache, no-store, must-revalidate')
      expect(line).toContain('--if-generation-match=0')
      expect(line).toContain(`gs://s3-autonomous-upgrade-3/${SCRATCH}/windows-`)
    }
    const x64 = JSON.parse(readFileSync(join(w.root, 'uploaded-windows-x64.json'), 'utf8'))
    const arm64 = JSON.parse(readFileSync(join(w.root, 'uploaded-windows-arm64.json'), 'utf8'))
    expect(Object.keys(x64).sort()).toEqual(['tim-windows-installer', 'tim-windows-x64'])
    expect(Object.keys(arm64)).toEqual(['tim-windows-arm64'])
    expect(x64['tim-windows-installer']).toEqual({
      version: VERSION, url: `https://cdn.autonomous.ai/harness/desktop/${VERSION}/Tim-install.exe`,
      sha256: sha(join(w.out, 'Tim-install.exe')), size: readFileSync(join(w.out, 'Tim-install.exe')).length,
      // Built by this release; no other entry says who built it.
      built: VERSION,
    })
    expect([x64['tim-windows-x64'], arm64['tim-windows-arm64']].map(entry => 'built' in entry)).toEqual([false, false])
    expect(arm64['tim-windows-arm64'].sha256).toBe(sha(join(w.out, 'Tim-windows-arm64.zip')))
    expect(copies(w.root).some(call => /\/(Harness-windows-|harness-install\.exe|harness-windows-)/.test(call))).toBe(false)
  })

  // The upload takes only the files the signing job recorded (#6363).
  it('uploads the three files that are as recorded', () => {
    const w = release()
    const result = run(w, [VERSION, w.out], { SIGN_RESULT: 'success', FILES_SHA256: recorded(w) })
    expect(result.status, result.stderr).toBe(0)
    expect(copies(w.root)).toHaveLength(5)
    for (const name of NAMES) expect(readFileSync(join(w.root, `uploaded-${name}`))).toEqual(readFileSync(join(w.out, name)))
    const x64 = JSON.parse(readFileSync(join(w.root, 'uploaded-windows-x64.json'), 'utf8'))
    expect(x64['tim-windows-installer'].built).toBe(VERSION)
  })

  it.each(NAMES)('uploads nothing when %s is not the file that was recorded', name => {
    const w = release()
    const other = 'a'.repeat(64)
    // A line given while signing is off holds too.
    for (const signing of ['success', 'skipped']) {
      const result = run(w, [VERSION, w.out], { SIGN_RESULT: signing, FILES_SHA256: recorded(w, { [name]: other }) })
      expect(result.status, `signing '${signing}'`).toBe(1)
      expect(result.stderr).toContain(`${name} has sha256 ${sha(join(w.out, name))}, not the recorded ${other}; nothing was uploaded: ${AGAIN}`)
    }
    expect(calls(w.root)).toEqual([])
  })

  it.each(NAMES)('compares %s with its sum before it opens any file', name => {
    const w = release()
    const line = recorded(w)
    writeFileSync(join(w.out, name), 'neither a zip nor a program')
    const result = run(w, [VERSION, w.out], { SIGN_RESULT: 'success', FILES_SHA256: line })
    expect(result.status).toBe(1)
    expect(result.stderr.trim()).toBe(`error: ${name} has sha256 ${sha(join(w.out, name))}, not the recorded ` +
      `${line.split(`${name}=`)[1].split(' ')[0].replaceAll('.', '')}; nothing was uploaded: ${AGAIN}.`)
    expect(calls(w.root)).toEqual([])
  })

  it.each(NAMES)('says what to do when the signing job handed on no sum of %s', name => {
    const w = release()
    const without = recorded(w).split(' ').filter(item => !item.startsWith(`${name}=`))
    // Without the file, with another in its place, with its name alone, and, for the first file asked for, no line at all.
    const lines = [without.join(' '), [...without, without[0]].join(' '), [...without, `${name}=`].join(' '), ...(name === NAMES[0] ? ['', ' '] : [])]
    for (const files of lines) {
      const result = run(w, [VERSION, w.out], { SIGN_RESULT: 'success', FILES_SHA256: files })
      expect(result.status, files).toBe(2)
      expect(result.stderr).toContain(`error: sign-windows handed on no sha256 of ${name}; nothing was uploaded: ${AGAIN}`)
    }
    expect(calls(w.root)).toEqual([])
  })

  it('names the job that owed the sum of a kept installer', () => {
    const w = release()
    const [x64, arm64, installer] = recorded(w).split(' ')
    for (const [files, owed] of [
      [`${x64} ${arm64}`, 'windows-installer handed on no sha256 of Tim-install.exe'],
      [`${x64} ${arm64} Tim-install.exe=`, 'windows-installer handed on no sha256 of Tim-install.exe'],
      [` ${installer}`, 'sign-windows handed on no sha256 of Tim-windows-x64.zip'],
    ]) {
      const result = run(w, [VERSION, w.out], { SIGN_RESULT: 'success', INSTALLER_KEPT: 'true', INSTALLER_BUILT: '1.3.1', FILES_SHA256: files })
      expect(result.status, files).toBe(2)
      expect(result.stderr).toContain(`error: ${owed}; nothing was uploaded: ${AGAIN}`)
    }
    expect(calls(w.root)).toEqual([])
  })

  it('refuses a signing job that neither succeeded nor was skipped', () => {
    const w = release()
    for (const signing of ['', 'failure', 'cancelled', 'required']) {
      const result = run(w, [VERSION, w.out], { SIGN_RESULT: signing, FILES_SHA256: recorded(w) })
      expect(result.status, `result '${signing}'`).toBe(2)
      expect(result.stderr).toContain('nothing was uploaded')
    }
    expect(calls(w.root)).toEqual([])
  })

  it('refuses a line that does not name each of the three files once, in one form', () => {
    const w = release()
    const line = recorded(w)
    const items = line.split(' ')
    const plain = (item: string) => item.replace(/=.*/, sum => sum.replaceAll('.', ''))
    const bad = [
      // A plain sum, and one with dots after half of it: only the one form is read.
      items.map(plain).join(' '),
      ...items.map(item => line.replace(item, plain(item))),
      ...items.map(item => line.replace(item, item.slice(0, -64) + item.slice(-64).replaceAll('.', ''))),
      ...items.map(item => items.filter(other => other !== item).join(' ')),
      ...items.map(item => `${line} ${item}`),
      `${items[0]} ${items[0]} ${items[2]}`, [...items].reverse().join(' '),
      ...items.map(item => line.replace(item, item.slice(0, -1))),
      ...items.map(item => line.replace(item, item.slice(0, -2))),
      ...items.map(item => line.replace(item, `${item}0.`)),
      ...items.map(item => line.replace(item, item.replace(/=.*/, `=${'A.'.repeat(64)}`))),
      line.replace('Tim-windows-x64.zip', 'Tim-windows-x64_zip'), line.replaceAll('=', ':'), line.replaceAll(' ', '  '),
      ` ${line}`, `${line} `, `${line}\n`, `${line} metadata.json=${'a.'.repeat(64)}`, ' ',
    ]
    const named: Array<Record<string, string>> = [{ SIGN_RESULT: 'success' }, { SIGN_RESULT: 'success', FILES_SHA256: '' },
      ...['success', 'skipped'].flatMap(signing => bad.map(files => ({ SIGN_RESULT: signing, FILES_SHA256: files })))]
    for (const env of named) {
      const result = run(w, [VERSION, w.out], env)
      expect(result.status, JSON.stringify(env)).toBe(2)
      expect(result.stderr).toContain('nothing was uploaded')
    }
    expect(calls(w.root)).toEqual([])
  })

  // The last release's Tim-install.exe, published again (#6348).
  it('uploads a kept installer under the new version, with the release that built it', () => {
    const w = release({ installer: program('1.3.1') })
    const installer = sha(join(w.out, 'Tim-install.exe'))
    const result = run(w, [VERSION, w.out], { SIGN_RESULT: 'success', INSTALLER_KEPT: 'true', INSTALLER_BUILT: '1.3.1', FILES_SHA256: recorded(w) })
    expect(result.status, result.stderr).toBe(0)
    const x64 = JSON.parse(readFileSync(join(w.root, 'uploaded-windows-x64.json'), 'utf8'))
    expect(x64['tim-windows-installer']).toMatchObject({
      version: VERSION, built: '1.3.1', sha256: installer,
      url: `https://cdn.autonomous.ai/harness/desktop/${VERSION}/Tim-install.exe`,
    })
  })

  it('uploads nothing when the kept installer is not the file that was checked', () => {
    const w = release()
    const result = run(w, [VERSION, w.out], { SIGN_RESULT: 'success', INSTALLER_KEPT: 'true', INSTALLER_BUILT: '1.3.1',
      FILES_SHA256: recorded(w, { 'Tim-install.exe': 'a'.repeat(64) }) })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Tim-install.exe')
    expect(result.stderr).toContain('nothing was uploaded')
    expect(calls(w.root)).toEqual([])
  })

  it('refuses a kept installer half named, or named in another form', () => {
    const w = release()
    const line = recorded(w)
    const kept = { INSTALLER_KEPT: 'true', INSTALLER_BUILT: '1.3.1', FILES_SHA256: line }
    const named: Array<Record<string, string>> = [
      // Without the release that built it, it would be published as built by this one.
      { ...kept, INSTALLER_BUILT: '' }, { ...kept, INSTALLER_BUILT: 'v1.3.1' },
      { ...kept, FILES_SHA256: '' }, { ...kept, FILES_SHA256: line.replace(/ Tim-install.*/, '') },
      { ...kept, FILES_SHA256: line.slice(0, -1) },
      // A new one was built by this release.
      { ...kept, INSTALLER_KEPT: 'false' }, { ...kept, INSTALLER_KEPT: '' },
    ]
    for (const env of [...named, ...named.map(env => ({ ...env, SIGN_RESULT: 'success' }))]) {
      const result = run(w, [VERSION, w.out], env)
      expect(result.status, JSON.stringify(env)).toBe(2)
      expect(result.stderr).toContain('nothing was uploaded')
    }
    expect(calls(w.root)).toEqual([])
  })

  it('points a candidate\'s parts at its own objects on the bucket origin', () => {
    const w = release()
    const prefix = `harness/desktop-candidates/77-1-${'a'.repeat(32)}`
    const result = run(w, [VERSION, w.out], { ARTIFACT_PREFIX: prefix, CDN_ASSET_BASE_URL: 'https://storage.googleapis.com/s3-autonomous-upgrade-3' })
    expect(result.status, result.stderr).toBe(0)
    const x64 = JSON.parse(readFileSync(join(w.root, 'uploaded-windows-x64.json'), 'utf8'))
    expect(x64['tim-windows-x64'].url).toBe(`https://storage.googleapis.com/s3-autonomous-upgrade-3/${prefix}/Tim-windows-x64.zip`)
  })

  it('stops at the first path that holds other bytes, before any part is written, and overwrites nothing', () => {
    const w = release()
    const result = run(w, [VERSION, w.out], { SHIM_MODE: 'exists' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`gs://s3-autonomous-upgrade-3/harness/desktop/${VERSION}/Tim-windows-x64.zip already holds different bytes`)
    expect(calls(w.root)).toHaveLength(1)
    expect(copies(w.root)).toEqual([])
  })

  it('a rerun that finds its own files already there skips each one and succeeds', () => {
    const w = release()
    expect(run(w, [VERSION, w.out]).status).toBe(0)
    const result = run(w, [VERSION, w.out])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.split('>> already uploaded: gs://s3-autonomous-upgrade-3/')).toHaveLength(6)
    expect(copies(w.root)).toHaveLength(5)
  })
})
