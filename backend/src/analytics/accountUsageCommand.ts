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
  /** Ctrl-C and the like: what is under way ends, and the sign-in with it. */
  stop: AbortSignal
}
const USAGE = `npm run -s usage:accounts -- --reason "<why, 10 to 200 characters, no email or name>" [--account <account id>]
  Without --account: a line for each account that has had a dial, the last connected first, 200 at a time.
  --stopped     those who stopped first
  --after <at>  go on where the page before ended
Each reading is logged with your account and the reason.`
const REQUEST_MS = 30_000

/** Why nothing was read, in words to show. */
class Refused extends Error {}
/** A backend's words, without what a terminal would obey. */
const plain = (words: string) => words.replace(/\p{Cc}/gu, ' ')
const local = ({ hostname }: URL) => ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)
/** https, or this computer's own. */
const safe = (address: string): boolean => {
  if (!URL.canParse(address)) return false
  const url = new URL(address)
  return url.protocol === 'https:' || (url.protocol === 'http:' && local(url))
}

/** Answers the exit code: 0 read, 1 not, 2 asked wrongly. */
export async function accountUsageCommand(args: string[], { backend, open, print, say, waitMs, stop }: CommandSettings): Promise<number> {
  let ask: { reason: string; account?: string; order?: 'recent' | 'stopped'; after?: string }
  try {
    const { reason, account, stopped, after } = parseArgs({ args, options: { reason: { type: 'string' }, account: { type: 'string' }, stopped: { type: 'boolean' }, after: { type: 'string' } } }).values
    const why = reason?.trim() ?? ''
    // An empty id is a slip, never the list. The backend holds the reason to the same.
    if (why.length < 10 || why.length > 200 || why.includes('@') || account === '' || after === '' || (account && (stopped || after))) throw new Error('usage')
    ask = account ? { reason: why, account } : { reason: why, order: stopped ? 'stopped' : 'recent', ...after ? { after } : {} }
  } catch { say(USAGE); return 2 }
  if (!safe(backend)) { say('usage:accounts signs in over https only'); return 2 }

  const post: Post = async <T>(path: string, body: object, { token, whole }: { token?: string; whole?: boolean } = {}): Promise<T> => {
    const late = AbortSignal.timeout(REQUEST_MS)
    const answer = await fetch(new URL(path, backend), { method: 'POST', body: JSON.stringify(body), redirect: 'error', signal: whole ? late : AbortSignal.any([late, stop]),
      headers: { 'content-type': 'application/json', ...token ? { authorization: `Bearer ${token}` } : {} } })
    const said = await answer.json().catch(() => { stop.throwIfAborted(); return null }) as { success?: boolean; data?: T; error?: { message?: string } } | null
    if (!answer.ok || !said?.success) throw new Refused(said?.error?.message ?? `The backend answered ${answer.status} and nothing to read`)
    return said.data as T
  }
  let refreshToken: string | undefined
  try {
    const session = await signIn(post, { open, say, waitMs, stop })
    // Without a session of Harness's own there is only the account's sign-in, which a command can't end.
    if (!session.harnessSession) throw new Refused('The backend could not make a sign-in for this reading. Try again later.')
    refreshToken = session.refreshToken
    stop.throwIfAborted()
    if (ask.account) print(JSON.stringify(await post('/api/product-usage/accounts', ask, { token: session.token }), null, 2))
    else {
      const { accounts, next } = await post<{ accounts: object[]; next: string | null }>('/api/product-usage/accounts', ask, { token: session.token })
      for (const account of accounts) print(JSON.stringify(account))
      say(`${accounts.length} accounts. ${next ? `There are more: ${ask.order === 'stopped' ? '--stopped ' : ''}--after ${plain(next)}` : 'That is all.'}`)
    }
    return 0
  } catch (error) {
    say(error instanceof Refused ? plain(error.message) : stop.aborted ? 'Stopped.' : 'No whole answer came from the backend. Try again.')
    return 1
  } finally {
    if (refreshToken) await post('/api/auth/revoke', { refreshToken }, { whole: true }).catch(() => say('The sign-in could not be ended. It ends by itself.'))
  }
}

/** whole: it runs to its end though the command is stopped. */
type Post = <T>(path: string, body: object, how?: { token?: string; whole?: boolean }) => Promise<T>

/** Signs in through the browser, as `harness login` does, and answers a session of this run's own. */
async function signIn(post: Post, { open, say, waitMs, stop }: Pick<CommandSettings, 'open' | 'say' | 'waitMs' | 'stop'>) {
  const server = createServer()
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  let timer: NodeJS.Timeout | undefined
  try {
    const redirectUri = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`
    const { authorizeUrl, tx } = await post<{ authorizeUrl: string; tx: string }>('/api/auth/authorize-native', { redirectUri, clientId: 'harness-cli' })
    if (!safe(authorizeUrl)) throw new Refused('The backend answered no sign-in page')
    const page = new URL(authorizeUrl), state = page.searchParams.get('state')
    const back = new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Refused('Nobody signed in')), waitMs)
      stop.addEventListener('abort', () => reject(stop.reason as Error), { once: true })
      server.on('request', (req, res) => {
        const url = URL.canParse(req.url ?? '', redirectUri) ? new URL(req.url!, redirectUri) : null
        // Any page or program here can call this port: only the answer to this sign-in counts.
        const ours = url?.pathname === '/callback' && url.searchParams.get('state') === state, code = ours && url.searchParams.get('code')
        res.writeHead(code ? 200 : 400, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end(code ? 'Signed in. You can close this page.' : 'Not signed in.')
        if (code) resolve(code)
        else if (ours && url.searchParams.has('error')) reject(new Refused('The sign-in was cancelled in the browser, or failed. Try again.'))
      })
    })
    stop.throwIfAborted()
    say(`Sign in as yourself in the browser:\n  ${page.href}`)
    open(page.href)
    const code = await back
    // Whole: stopped halfway, the backend would keep a session nobody can end.
    return await post<{ token: string; refreshToken?: string; harnessSession?: boolean }>('/api/auth/exchange',
      { code, state, tx, harnessSession: { kind: 'viewer', label: 'usage:accounts' } }, { whole: true })
  } finally {
    clearTimeout(timer)
    server.closeAllConnections()
    server.close()
  }
}
