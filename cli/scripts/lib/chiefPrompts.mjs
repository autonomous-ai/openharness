import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const FOLDER = new URL('../../src/chief/brain/prompts/', import.meta.url)

/** Chief's prompts by name, as JSON: the installed CLI is cli.js alone (src/chief/brain/prompts.ts reads them). */
export const readChiefPrompts = () => JSON.stringify(Object.fromEntries(readdirSync(fileURLToPath(FOLDER))
  .filter((file) => file.endsWith('.md'))
  .map((file) => [file.slice(0, -'.md'.length), readFileSync(new URL(file, FOLDER), 'utf8')])))
