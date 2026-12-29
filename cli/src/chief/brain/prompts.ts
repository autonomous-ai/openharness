/** The words the model is given, files of their own in `prompts/`: `prompt('talk')` is `prompts/talk.md`. */
import { readFileSync } from 'node:fs'

declare const __CHIEF_PROMPTS__: Record<string, string>

// The release bundle carries them inside cli.js (build-bundle.mjs `define`); a dev checkout and the tests read the files,
// from src/ or from dist/, which has none of its own.
export function prompt(name: string): string {
  const text = typeof __CHIEF_PROMPTS__ === 'object' ? __CHIEF_PROMPTS__[name]
    : readFileSync(new URL(`../../../src/chief/brain/prompts/${name}.md`, import.meta.url), 'utf8')
  if (text === undefined) throw new Error('no such prompt')
  return text.trim()
}
