/** vscodeExtensionBundle.mjs: a build's version as the VS Code extension's (a dev label's all-numeric part with a
 *  leading zero gets a letter, so it stays semver). */
export function extensionVersion(version: string): string

/** vscodeExtensionBundle.mjs: JSON of { manifest, main }, the extension's package.json at that version and its one
 *  bundled CommonJS file. */
export function readVscodeExtensionBundle(version: string): Promise<string>
