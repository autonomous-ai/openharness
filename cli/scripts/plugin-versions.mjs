// Writes each Claude Code plugin's version into the repository's plugins/*/.claude-plugin/plugin.json, as the bundle
// stamps it: a GitHub marketplace installs that file as it is (#5562). Run it after a change to a plugin file Claude Code
// loads; claudePluginBundle.spec.ts fails until it is run.
import { writePluginVersions } from './lib/claudePluginBundle.mjs'

for (const [plugin, version] of Object.entries(writePluginVersions())) console.log(`${plugin} ${version}`)
