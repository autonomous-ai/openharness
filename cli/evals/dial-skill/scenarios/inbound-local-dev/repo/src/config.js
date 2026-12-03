const REQUIRED = ['KELPMAIL_API_BASE', 'KELPMAIL_SIGNING_SECRET']
const SECRET_PREFIX = 'kpm_sec_'

/** What keeps the inbox from starting with these settings, one line each; none when it can start. */
export function configProblems(env) {
  const problems = REQUIRED.filter((name) => !env[name]).map((name) => `${name} is not set`)
  if (env.KELPMAIL_API_BASE && !/^https?:\/\/\S+$/.test(env.KELPMAIL_API_BASE)) {
    problems.push('KELPMAIL_API_BASE must be an http or https address')
  }
  if (env.KELPMAIL_SIGNING_SECRET && !env.KELPMAIL_SIGNING_SECRET.startsWith(SECRET_PREFIX)) {
    problems.push(`KELPMAIL_SIGNING_SECRET must start with ${SECRET_PREFIX}`)
  }
  if (env.PORT && !/^\d+$/.test(env.PORT)) problems.push('PORT must be a number')
  return problems
}
