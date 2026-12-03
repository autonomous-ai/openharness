import { configProblems } from '../src/config.js'
import { loadEnv } from '../src/env.js'

const env = loadEnv()
const problems = configProblems(env)
if (problems.length > 0) {
  for (const problem of problems) console.error(`dev:check: ${problem}`)
  console.error('dev:check: local setup is in docs/local-dev.md')
  process.exit(1)
}
console.log(`dev:check: ok, Kelpmail API at ${env.KELPMAIL_API_BASE}`)
