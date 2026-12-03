// npm run smoke: sends one message of each kind the shop sends to our Quillmesh sandbox project, after a change to the
// SDK, and says whether the batch was taken. It reads QUILLMESH_SANDBOX_TOKEN from .env.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { connect } from '../src/lib/analytics.js'

const envFile = fileURLToPath(new URL('../.env', import.meta.url))
if (existsSync(envFile)) process.loadEnvFile(envFile)

const token = process.env.QUILLMESH_SANDBOX_TOKEN ?? ''
if (token === '') {
  console.error('smoke: QUILLMESH_SANDBOX_TOKEN is not set. The smoke batch goes to the Quillmesh sandbox project, which takes a sandbox token; put one in .env.')
  process.exit(1)
}
// The sandbox never feeds the dashboards; a smoke batch sent with the production key would.
if (token === process.env.QUILLMESH_WRITE_KEY) {
  console.error('smoke: QUILLMESH_SANDBOX_TOKEN is the production key. The smoke batch goes to the sandbox project only.')
  process.exit(1)
}

const sandbox = connect(token)
sandbox.identify('usr_smoke', { name: 'Smoke Check', instrument: 'piano' })
sandbox.alias('anon_smoke', 'usr_smoke')
sandbox.page('Score', { userId: 'usr_smoke', scoreId: 'scr_smoke' })
sandbox.track('Smoke Check', { userId: 'usr_smoke' })
const { sent } = await sandbox.flush()
console.log(`smoke: the sandbox project took ${sent} messages`)
