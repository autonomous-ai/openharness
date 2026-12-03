/** Every setting the digest scripts use, read from the environment in one place. */

export class ConfigError extends Error {}

export function loadConfig(env = process.env) {
  const mailquayKey = env.MAILQUAY_KEY
  if (!mailquayKey) throw new ConfigError('Mailquay API key is missing: MAILQUAY_KEY is not set')
  const from = env.DIGEST_FROM
  if (!from) throw new ConfigError('DIGEST_FROM is not set')
  const list = env.DIGEST_LIST
  if (!list) throw new ConfigError('DIGEST_LIST is not set')
  return { mailquayKey, from, list }
}
