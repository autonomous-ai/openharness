// What the feed takes from the environment, checked before anything runs.
const NEEDED = ['CRAGSORREL_ACCOUNT', 'CRAGSORREL_TOKEN']

function cragsorrelEnv(env) {
  const missing = NEEDED.filter((name) => !env[name])
  if (missing.length > 0) throw new Error(`not set: ${missing.join(', ')} (see .env.sample)`)
  return Object.fromEntries(NEEDED.map((name) => [name, env[name]]))
}

module.exports = { cragsorrelEnv }
