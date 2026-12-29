import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url))
/** pluginFolder.ts's SEGMENT: the folder writer takes no other name, so a build that carried one would never
 *  install. */
const SEGMENT = /^[A-Za-z0-9._-]+$/
const MARKETPLACE = '.claude-plugin/marketplace.json'
const MANIFEST = '.claude-plugin/plugin.json'
/** What Claude Code installs of each plugin, by path inside it; a trailing `/` is a folder carried whole. The device
 *  plugin's folder serves Codex too, so it carries Codex's manifest unstamped (Codex installs it as `local`); Claude
 *  Code ignores it and `hooks/codex.json`. Never the device plugin's tests, the harness plugin's Codex and Cursor
 *  manifests, or Cursor's `mcp.json` (Claude Code reads `.mcp.json`). */
const PLUGINS = {
  'plugins/harness-device': [MANIFEST, '.codex-plugin/plugin.json', 'hooks/', 'README.md'],
  'plugins/harness': [MANIFEST, '.mcp.json', 'skills/', 'assets/', 'README.md'],
}
/** Carried, but left out of the version, by path from the repository's root: what Claude Code never loads. Claude Code
 *  shows the person an update at each new version, and a release that changed only these showed one for nothing
 *  (#5562): the READMEs are docs no agent loads, and the device plugin's Codex-only files are Codex's (Codex installs
 *  from the marketplace folder, has no version and fingerprints the whole folder, so it is unaffected). The device
 *  plugin's `hooks/device.js` serves both engines and stays in. */
const UNVERSIONED = ['plugins/harness-device/README.md', 'plugins/harness/README.md',
  'plugins/harness-device/.codex-plugin/plugin.json', 'plugins/harness-device/hooks/codex.json',
  'plugins/harness-device/hooks/codex-asked', 'plugins/harness-device/hooks/codex-start',
  'plugins/harness-device/hooks/codex-stop']
/** Claude Code and Codex run the device plugin's hooks by their paths, so the folder must write them executable. */
const EXECUTABLE = ['plugins/harness-device/hooks/asked', 'plugins/harness-device/hooks/codex-asked', 'plugins/harness-device/hooks/start',
  'plugins/harness-device/hooks/codex-start', 'plugins/harness-device/hooks/stop', 'plugins/harness-device/hooks/codex-stop']
/** Fatal, so a file that is not UTF-8 fails the build rather than ship mangled; the BOM kept, as `readFileSync`'s
 *  `utf8` keeps it. */
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** The text of [key] under [root]; throws on a name the folder would not take, or bytes that are not UTF-8. */
function readText(root, key) {
  if (!key.split('/').every((segment) => SEGMENT.test(segment))) {
    throw new Error(`${key}: Claude Code's marketplace folder takes only letters, digits, '.', '_' and '-' in a name`)
  }
  try {
    return UTF8.decode(readFileSync(join(root, key)))
  } catch (error) {
    if (error instanceof TypeError) throw new Error(`${key}: Claude Code's marketplace carries only UTF-8 text`)
    throw error
  }
}

/** The marketplace's text; throws when it lists a plugin from anywhere but a folder the build carries, as Claude Code
 *  installs each from where the marketplace says, and would find nothing of it in Harness's folder. */
function marketplaceText(root) {
  const text = readText(root, MARKETPLACE)
  const carried = Object.keys(PLUGINS).map((plugin) => `./${plugin}`)
  for (const { name, source } of JSON.parse(text).plugins) {
    if (!carried.includes(source)) throw new Error(`${MARKETPLACE}: ${name} is not from a folder this build carries (${carried.join(', ')})`)
  }
  return text
}

/** [text], a plugin.json, parsed, with no `version` key. */
function unversioned(text) {
  const manifest = JSON.parse(text)
  delete manifest.version
  return manifest
}

/** [text], a plugin.json, at [version], its last key. */
function stamped(text, version) {
  return `${JSON.stringify({ ...unversioned(text), version }, null, 2)}\n`
}

/** Of [plugin], a folder under [root]: { texts: [path, text][] of the files Claude Code installs, by posix path inside
 *  it, sorted; version: 0.0.0 plus a hash of those files but the ones in UNVERSIONED }. The manifest is hashed by its
 *  content without its `version`, so a version written into it moves nothing: the repository's is a fixed point. */
function readPlugin(root, plugin) {
  const paths = PLUGINS[plugin].flatMap((entry) => !entry.endsWith('/') ? [entry]
    : readdirSync(join(root, plugin, entry), { recursive: true, withFileTypes: true })
      .filter((dirent) => dirent.isFile())
      // Posix keys, so a build on Windows carries the same JSON.
      .map((dirent) => relative(join(root, plugin), join(dirent.parentPath, dirent.name)).split(sep).join('/')))
    .sort()
  const texts = paths.map((path) => [path, readText(root, `${plugin}/${path}`)])
  const versioned = texts.filter(([path]) => !UNVERSIONED.includes(`${plugin}/${path}`))
    // A Windows checkout's CRLF (core.autocrlf) must not move the version (#5562): only the hash reads LF, the carried
    // text is the checkout's.
    .map(([path, text]) => [path,
      path === MANIFEST ? JSON.stringify(unversioned(text)) : text.replaceAll('\r\n', '\n')])
  return { texts, version: `0.0.0+${createHash('sha256').update(JSON.stringify(versioned)).digest('hex').slice(0, 8)}` }
}

/** { [plugin folder from the repository's root]: version }: the version Claude Code sees of each plugin, so it shows an
 *  update when a file it loads changes, and only then (#5562). One function for both places Claude Code reads it: the
 *  manifest the bundle stamps, and the repository's own, which a GitHub marketplace installs as it is. */
export function pluginVersions(root = REPO_ROOT) {
  return Object.fromEntries(Object.keys(PLUGINS).map((plugin) => [plugin, readPlugin(root, plugin).version]))
}

/** Writes each plugin's version into the repository's `.claude-plugin/plugin.json`, the bundle's text, and returns
 *  pluginVersions. A GitHub marketplace (`known_marketplaces.json`: github, autonomous-ai/openharness) installs the
 *  repository's file as it is: with no version Claude Code took the commit's, an update at each commit to main
 *  (#5562). `npm run plugin-versions` runs it; claudePluginBundle.spec.ts fails until a change is followed by it. */
export function writePluginVersions(root = REPO_ROOT) {
  const versions = pluginVersions(root)
  for (const [plugin, version] of Object.entries(versions)) {
    writeFileSync(join(root, plugin, MANIFEST), stamped(readText(root, `${plugin}/${MANIFEST}`), version))
  }
  return versions
}

/** JSON of { files: { [path in the marketplace folder]: text }, executable: string[] }: the repository's marketplace,
 *  and of each plugin the files Claude Code installs, its `plugin.json` at pluginVersions' version, the text
 *  writePluginVersions commits; a CLI release that changes no file changes no byte of the folder Codex fingerprints for
 *  trust. [root] is the repository's root; a test hands its own. Throws on a name the folder writer would not take, a
 *  file that is not UTF-8 text, or a marketplace plugin the build does not carry. */
export function readClaudePluginBundle(root = REPO_ROOT) {
  const files = { [MARKETPLACE]: marketplaceText(root) }
  for (const plugin of Object.keys(PLUGINS)) {
    const { texts, version } = readPlugin(root, plugin)
    for (const [path, text] of texts) files[`${plugin}/${path}`] = path === MANIFEST ? stamped(text, version) : text
  }
  const sorted = Object.fromEntries(Object.keys(files).sort().map((key) => [key, files[key]]))
  return JSON.stringify({ files: sorted, executable: EXECUTABLE })
}
