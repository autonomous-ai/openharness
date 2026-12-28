import { createServer } from 'node:http'
import { parseArgs } from 'node:util'

/** `npm run usage:accounts`: a dial's use by account, for the people the backend names (backend/README.md). The reader signs in in the
 *  browser each time; the sign-in stays in memory and is ended before the command does. The backend decides who reads, and logs it. */
export interface CommandSettings {
  backend: string
  open: (address: string) => void
  /** What was read. */
  print: (line: string) => void
  /** Everything else, never a token. */
  say: (line: string) => void
  /** For the browser to come back. */
  waitMs: number
}
const USAGE = `npm run -s usage:accounts -- --reason "<why, 10 to 200 characters, no email or name>" [--account <account id>]
  Without --account: a line for each account that has had a dial, the last connected first, 200 at a time.
  --stopped     those who stopped first
  --after <at>  go on where the page before ended
Each reading is logged with your account and the reason.`
const REQUEST_MS = 30_000

/** The backend's answer in its own words, to show as it is. */
class Refused extends Error {}
const local = ({ hostname }: URL) => ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)
/** https, or this computer's own. */
const safe = (address: string): boolean => {
  if (!URL.canParse(address)) return false
  const url = new URL(address)
  return url.protocol === 'https:' || (url.protocol === 'http:' && local(url))
}

/** Answers the exit code: 0 read, 1 not, 2 asked wrongly. */
export async function accountUsageCommand(args: string[], { backend, open, print, say, waitMs }: CommandSettings): Promise<number> {
  let ask: { reason: string; account?: string; order?: 'recent' | 'stopped'; after?: string }
  try {
    const { reason, account, stopped, after } = parseArgs({ args, options: { reason: { type: 'string' }, account: { type: 'string' }, stopped: { type: 'boolean' }, after: { type: 'string' } } }).values
    if (!reason || (account && (stopped || after))) throw new Error('usage')
    ask = account ? { reason, account } : { reason, order: stopped ? 'stopped' : 'recent', ...after ? { after } : {} }
  } catch { say(USAGE); return 2 }
  if (!safe(backend)) { say('usage:accounts signs in over https only'); return 2 }

  const post = async <T>(path: string, body: object, token?: string): Promise<T> => {
    const answer = await fetch(new URL(path, backend), { method: 'POST', body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(REQUEST_MS),
      headers: { 'content-type': 'application/json', ...token ? { authorization: `Bearer ${token}` } : {} } })
    const said = await answer.json().catch(() => null) as { success?: boolean; data?: T; error?: { message?: string } } | null
    if (!answer.ok || !said?.success) throw new Refused(said?.error?.message ?? `The backend answered ${answer.status}`)
    return said.data as T
  }
  let refreshToken: string | undefined
  try {
    const session = await signIn(post, { open, say, waitMs })
    refreshToken = session.refreshToken
    if (ask.account) print(JSON.stringify(await post('/api/product-usage/accounts', ask, session.token), null, 2))
    else {
      const { accounts, next } = await post<{ accounts: object[]; next: string | null }>('/api/product-usage/accounts', ask, session.token)
      for (const account of accounts) print(JSON.stringify(account))
      say(`${accounts.length} accounts. ${next ? `There are more: --after ${next}` : 'That is all.'}`)
    }
    return 0
  } catch (error) {
    say(error instanceof Refused ? error.message : 'Nothing was read: the backend could not be reached. Try again.')
    return 1
  } finally {
    if (refreshToken) await post('/api/auth/revoke', { refreshToken }).catch(() => say('The sign-in could not be ended. It ends by itself.'))
  }
}

/** Signs in through the browser, as `harness login` does, and answers a session of this run's own. */
async function signIn(post: <T>(path: string, body: object) => Promise<T>, { open, say, waitMs }: Pick<CommandSettings, 'open' | 'say' | 'waitMs'>) {
  const server = createServer()
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  let timer: NodeJS.Timeout | undefined
  try {
    const redirectUri = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`
    const { authorizeUrl, tx } = await post<{ authorizeUrl: string; tx: string }>('/api/auth/authorize-native', { redirectUri, clientId: 'harness-cli' })
    if (!safe(authorizeUrl)) throw new Refused('The backend answered no sign-in page')
    const back = new Promise<{ code: string; state: string }>((resolve, reject) => {
      timer = setTimeout(() => reject(new Refused('Nobody signed in')), waitMs)
      server.on('request', (req, res) => {
        const url = new URL(req.url ?? '/', redirectUri), code = url.searchParams.get('code'), state = url.searchParams.get('state')
        const came = url.pathname === '/callback' && code && state
        res.writeHead(came ? 200 : 400, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end(came ? 'Signed in. You can close this page.' : 'Not signed in.')
        // The backend holds the state against the one it gave out.
        if (came) resolve({ code, state })
      })
    })
    say(`Sign in as yourself in the browser:\n  ${authorizeUrl}`)
    open(authorizeUrl)
    return await post<{ token: string; refreshToken?: string }>('/api/auth/exchange', { ...await back, tx, harnessSession: { kind: 'viewer', label: 'usage:accounts' } })
  } finally {
    clearTimeout(timer)
    server.closeAllConnections()
    server.close()
  }
}
