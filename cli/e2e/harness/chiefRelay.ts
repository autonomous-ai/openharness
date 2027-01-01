/**
 * What Chief reaches beyond this computer, faked on 127.0.0.1: the model, in Anthropic's streaming format, and the voice.
 *
 * The model is a function of the test's: it is given a request as Claude Code really sends it, and answers with words,
 * tool calls or a way of failing. Everything else is real: Claude Code runs the tools, over MCP, in Chief's process.
 * Every byte that left the computer is kept (`sent`), so a test can look for what must never be in it.
 *
 * The voice writes the words it was given into the sound (`wordsIn` reads them back), long enough to need many frames.
 *
 * Both answer at once, or at a `pace`, as real ones take their time.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export interface ModelTool { name: string; input_schema?: Record<string, unknown> }
export interface ModelRequest {
  model: string
  system?: unknown
  tools?: ModelTool[]
  stream?: boolean
  tool_choice?: { type: string }
  messages: Array<{ role: string; content: string | Array<Record<string, any>> }>
}
/** `use` names a tool as chief.md does; Claude Code's own name for it is found among those it offered. */
export type Block = string | { use: string; input: Record<string, unknown> }
export type Answer = Block[] | { status: number } | { hang: true } | { raw: string }
export type Mind = (request: Look) => Answer | undefined | Promise<Answer | undefined>

/** `look`: a call of its own about one agent, with no tools (brain/look.ts). `ideas`: the third mind, which may only look things up (brain/ideas.ts). */
export type Session = 'think' | 'talk' | 'ideas' | 'look' | 'none'

/** One request to the model, read as a test asks about it. */
export class Look {
  readonly session: Session
  /** [isElsewhere]: asked of DeepSeek, and not of our own model (model.ts). */
  constructor(readonly request: ModelRequest, readonly isElsewhere = false) {
    const has = (tool: string) => this.tool(tool) !== undefined
    this.session = has('open_decision') ? 'think' : has('decide') ? 'talk' : has('search') ? 'ideas' : request.tools?.length ? 'none' : 'look'
  }
  /** Claude Code's name for one of Chief's tools, when it is offered. */
  tool(name: string): string | undefined { return this.request.tools?.map((tool) => tool.name).find((offered) => offered === name || offered.endsWith(`__${name}`)) }
  /** Every word it was given in this conversation. */
  get text(): string { return this.request.messages.filter(({ role }) => role === 'user').map(({ content }) => textOf(content)).join('\n') }
  /** The words of the newest message that is not a tool's answer. */
  get asked(): string {
    for (const message of [...this.request.messages].reverse()) {
      if (message.role !== 'user') continue
      const text = textOf(message.content)
      if (text) return text
    }
    return ''
  }
  /** Tool answers since the newest words, oldest first. */
  get results(): string[] {
    const out: string[] = []
    for (const message of [...this.request.messages].reverse()) {
      if (message.role !== 'user') continue
      if (textOf(message.content)) break
      if (Array.isArray(message.content)) for (const block of [...message.content].reverse()) if (block.type === 'tool_result') out.unshift(typeof block.content === 'string' ? block.content : textOf(block.content))
    }
    return out
  }
}
const textOf = (content: unknown): string => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((block) => block?.type === 'text').map((block) => String(block.text)).filter((text) => !text.startsWith('<system-reminder>')).join('\n') : ''

/** Of the words that are to go, in a request as it comes. */
const TOLD = /(?:It is told|The agent is told to do this): \\"/

export class ChiefRelay {
  /** Every request, whole: its path, headers and body, as text. */
  readonly sent: string[] = []
  /** The keys they came with. */
  readonly keys = new Set<string>()
  readonly looks: Look[] = []
  readonly spoken: string[] = []
  mind: Mind = () => undefined
  /** How DeepSeek fails, where it does: it refuses, never answers, answers and then says nothing, or breaks off before its first word; or does either of
   *  these two once it has said so much. */
  elsewhere?: { status: number } | 'hangs' | 'is silent' | 'breaks' | { says: string; then: 'is silent' | 'breaks' }
  /** So often it was asked, however it took that. */
  elsewhereAsked = 0
  /** Ours has no room for any request, as its server once said of each (2027-01-01); and how often it was asked since. */
  hasNoRoom = false
  roomAsked = 0
  /** A model, or a server between, that calls its tools also where the request says that it has none to choose (brain/door.ts). */
  isWilful = false
  /** What the second reader takes words for that answer a question (brain/reads.ts): an option by its number from 1, or one of its words. Left
   *  out, or undefined: it says nothing, and what goes is what one reader says. */
  reads?: (heard: string) => string | undefined
  /** Whether they want an agent to be told now (brain/settled.ts), or decide nothing by it. */
  settles: (said: string) => 'send' | 'open' = () => 'send'
  /** Whom words are for, where Chief asks the model for that one word first (brain/toWhom.ts): how likely it is not the room, 0 to 1. Without it
   *  the server has no such question, as before. */
  whom?: (heard: string) => number | { status: number } | { hang: true }
  /** How long that word takes. */
  whomMs = 0
  /** Whether the notes of a project bear out what is to be said of it, where Chief asks the model for that one word (brain/passing.ts): how
   *  likely it is a yes, 0 to 1. Without it the server has no such question, as before. */
  bears?: (sentence: string) => number | { status: number }
  /** Which option the agent itself proposes, by its letter, where Chief asks the model for that one word (decide/proposes.ts). Without it the
   *  server has no such question, as before. */
  proposes?: (question: string) => string
  /** Which of the options the person would choose, by what they chose before, where Chief asks the model for its letter once for each order of
   *  them (decide/recall.ts). Without it the server has no such question, as before. */
  recalls?: (options: string[]) => string
  /** What it makes of a word that sounds like an agent's name (brain/nearName.ts): that name, a word of their own, or nothing in time. */
  nearName: 'name' | 'word' | 'hangs' = 'word'
  /** The one word it says to what Chief asks with [system], as reading an old answer does (decide/read.ts). Left out, or undefined: as below. */
  says?: (system: string, told: string) => string | undefined
  /** How likely it is a small thing, that can be made the other way tomorrow, where Chief asks the model for that one word before it takes one alone
   *  (decide/final.ts). Without it the server has no such question, and Chief takes nothing. */
  frees?: (question: string) => number | { status: number }
  /** Whether what an agent is about to be told can never be taken back, where Chief asks the model for that one word (brain/effect.ts). It asks that of every
   *  order whose words do not say it, and one that gets no answer is read back first: so every story has one, and undefined is that the server has none. */
  lasts: (told: string) => boolean | undefined = (told) => /(?<!\p{L})(?:delet|xoá|xóa)/iu.test(told)
  /** Whether they would think that something went by a sentence that Chief wants to say, where nothing did (brain/claims.ts), and whether a message is what they
   *  want that agent to get now (brain/fits.ts). It asks the one of every sentence and the other of every message, and without an answer neither goes: so every story
   *  has both. */
  claims: (sentence: string, said: string) => boolean = (sentence) => /^(?:sent|done|on it|i(?:['’]ve| have)? (?:told|asked|sent|passed)|i['’]ll (?:tell|ask|let)|đã (?:gửi|nhắn|hỏi|báo))(?!\p{L})|^\p{Lu}\p{L}* (?:opens|takes|does|starts|has) (?:it|that)(?: now)?[.!]?$/iu.test(sentence)
  /** Left as it is, only a yes that they did not give is none of theirs: many a story has a model that makes one up. */
  fits: (message: string, said: string, /** The names of whom it goes to. */ to: string) => 'so' | 'more' | 'against' | 'before' | 'empty' = (message, said) =>
    (/^(?:yes|okay|go ahead)(?![a-z])/i.test(message) && !/(?<!\p{L})(?:yes|yeah|ok|okay|sure|go ahead|let|may|agree|ừ|được)(?!\p{L})/iu.test(said) ? 'against' : 'so')
  /** How likely it is that they were through with what they had said until a pause (brain/through.ts), and how long that takes to tell. Unset: they were. */
  throughs: (said: string, /** Seconds. */ silent: number) => number | { through: number; telling: number } | { status: number } = () => 1
  throughMs = 0
  /** The words it was asked that of. */
  readonly judged: string[] = []
  /** Every request is refused, as with a key that is good no more. */
  isKeyRefused = false
  /** How long the model takes in a conversation: to its first word, and for each few letters from there on. */
  pace = { firstMs: 0, lettersMs: 0 }
  /** Whose voice said what: each agent has its own on LIVE. */
  readonly voiced: Array<{ voice: string; text: string }> = []
  /** When it had written the last of an answer, ms since the epoch. */
  wroteAt = 0
  /** The voice: how long it takes, whether it works, and how many letters it says in a second. */
  voice: { delayMs: number; status: number; letters?: number } = { delayMs: 0, status: 200 }
  private readonly open = new Set<ServerResponse>()
  private ids = 0
  private constructor(private readonly server: Server, readonly url: string) {}

  static async start(): Promise<ChiefRelay> {
    let relay: ChiefRelay
    const server = createServer((req, res) => { void relay.answer(req, res).catch(() => res.destroy()) })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    relay = new ChiefRelay(server, `http://127.0.0.1:${(server.address() as { port: number }).port}`)
    return relay
  }
  /** The key file of a tester whose relay is this one. The key is a shape, not a key. */
  get keyFile(): string { return JSON.stringify({ key: KEY, url: this.url }) }
  /** Chief has its model and its voice from here on the computer whose home folder is [home]. */
  serves(home: string): void {
    const config = join(home, '.config', 'harness')
    mkdirSync(config, { recursive: true, mode: 0o700 })
    writeFileSync(join(config, 'pro-relay.key'), this.keyFile, { mode: 0o600 })
  }
  of(session: Session): Look[] { return this.looks.filter((look) => look.session === session) }

  async close(): Promise<void> {
    for (const res of this.open) res.destroy()
    this.server.closeAllConnections()
    await new Promise<void>((done) => this.server.close(() => done()))
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.open.add(res)
    res.once('close', () => this.open.delete(res))
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks).toString('utf8')
    this.sent.push(`${req.method} ${req.url}\n${JSON.stringify(req.headers)}\n${body}`)
    const path = req.url!.split('?')[0]!
    const keys = [req.headers['x-api-key'], req.headers['xi-api-key'], req.headers.authorization?.replace(/^Bearer /, '')].filter((key) => key)
    for (const key of keys) this.keys.add(String(key))
    if (this.isKeyRefused || !keys.length) { res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })); return }
    if (path.includes('/text-to-speech/')) return this.speak(body, res, /\/text-to-speech\/([^/]+)/.exec(path)![1]!)
    if (path.endsWith('/count_tokens')) { res.end('{"input_tokens":100}'); return }
    if (this.hasNoRoom && !path.startsWith('/deepseek/')) {
      this.roomAsked++
      res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"code":"context_length_exceeded","message":"The input is longer than this model\'s limit of 1 tokens.","type":"invalid_request_error"}}')
      return
    }
    if (path.endsWith('/chat/completions') && this.says) {
      const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> }, word = this.says(messages[0]!.content, messages.at(-1)!.content)
      if (word !== undefined) return this.word([word, word === '0' ? 'a' : '0'], 0.95, res)
    }
    if (path.endsWith('/chat/completions') && body.includes('The person, since they began: ')) return this.through(body, res)
    // Whom they name as Chief asked whom an order is for is the one they pick (brain/picks.ts), but for one that they call busy.
    // A quiet goes on, unless the story says that they take it back (brain/quietOver.ts).
    if (path.endsWith('/chat/completions') && body.includes('They asked it to be quiet for a while, and it is.')) return this.word(['still', 'over'], 0.98, res)
    if (path.endsWith('/chat/completions') && body.includes('Tell whether they pick that one to do it')) return this.word(['yes', 'no'], /They said: [^\n]*(?:busy|\bnot\b|bận)/i.test(body) ? 0.02 : 0.98, res)
    if (path.endsWith('/chat/completions') && body.includes('Write one word: open or shown.')) return this.word(['shown', 'open'], 0.98, res)
    // An agent is to hear at once of what they say (brain/settled.ts). With no word of that each order is asked about first.
    if (path.endsWith('/chat/completions') && body.includes('Write one word: send, hold, later or open.')) return this.settle(body, res)
    // What they said beside an order goes along with it (brain/needed.ts).
    if (path.endsWith('/chat/completions') && body.includes('Write one word: needed or beside.')) return this.word(['needed', 'beside'], 0.97, res)
    // A word that sounds like an agent's name is a word of their own (brain/nearName.ts).
    if (path.endsWith('/chat/completions') && body.includes('Write one word: name or word.')) {
      if (this.nearName !== 'hangs') this.word(['name', 'word'], this.nearName === 'name' ? 0.98 : 0.02, res)
      return
    }
    if (path.endsWith('/chat/completions') && this.whom && body.includes('Heard now: ')) return this.judge(body, res)
    if (path.endsWith('/chat/completions') && this.reads && body.includes('own, later, over, else')) return this.read(body, res)
    if (path.endsWith('/chat/completions') && this.bears && body.includes('The sentence: ')) return this.bear(body, res)
    if (path.endsWith('/chat/completions') && this.frees && body.includes('Write one word: free or ask.')) return this.free(body, res)
    if (path.endsWith('/chat/completions') && this.proposes && body.includes('The end of what the agent wrote:')) return this.propose(body, res)
    if (path.endsWith('/chat/completions') && this.recalls && body.includes('What they chose before:')) return this.recall(body, res)
    if (path.endsWith('/chat/completions') && /Write one word: (?:sent or open\.|so, more, against, before or empty\.)/.test(body)) return this.compare(body, res)
    if (path.endsWith('/chat/completions') && TOLD.test(body)) return this.weigh(body, res)
    if (!path.endsWith('/messages')) { res.writeHead(404).end('{}'); return }
    const look = new Look(JSON.parse(body) as ModelRequest, path.startsWith('/deepseek/'))
    if (look.isElsewhere) {
      this.elsewhereAsked++
      if (this.elsewhere === 'hangs') return
      if (typeof this.elsewhere === 'object' && 'status' in this.elsewhere) { res.writeHead(this.elsewhere.status, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'); return }
      if (this.elsewhere) {
        res.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders()
        const { says, then } = typeof this.elsewhere === 'object' ? this.elsewhere : { says: undefined, then: this.elsewhere }
        const event = (type: string, data: Record<string, unknown>) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
        if (says !== undefined || then === 'breaks') event('message_start', { message: { id: `msg_${++this.ids}`, type: 'message', role: 'assistant', model: look.request.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } })
        if (says !== undefined) {
          event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
          for (const text of says.match(/[^]{1,24}/g) ?? []) event('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
        }
        if (then === 'breaks') {
          // It is asked as they pause, and what it wrote is said once they are through, some 0.7 s later: a line that breaks before that takes it along, and it is asked again.
          setTimeout(() => res.destroy(), says === undefined ? 200 : 1_000)
        } else {
          // As its own service does under load, until its turn comes.
          const alive = setInterval(() => { res.write(': keep-alive\n\n') }, 1_000)
          res.once('close', () => clearInterval(alive))
        }
        return
      }
    }
    this.looks.push(look)
    const answer = await this.mind(look) ?? ['Nothing to do.']
    if (res.destroyed) return
    if ('hang' in answer) return
    if ('status' in answer) { res.writeHead(answer.status, { 'content-type': 'application/json', 'retry-after': '1' }).end(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })); return }
    res.writeHead(200, { 'content-type': look.request.stream ? 'text/event-stream' : 'application/json' })
    if ('raw' in answer) { res.end(answer.raw); return }
    if (look.request.stream) return this.stream(look, look.request.tool_choice?.type === 'none' && !this.isWilful ? answer.filter((block) => typeof block === 'string') : answer, res)
    res.end(JSON.stringify({
      id: `msg_${++this.ids}`, type: 'message', role: 'assistant', model: look.request.model, stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 },
      content: answer.map((block) => ({ type: 'text', text: typeof block === 'string' ? block : '' })),
    }))
  }

  private read(body: string, res: ServerResponse): void {
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> }, heard = /They: "([^\n]*)"\n\nThe question: /.exec(messages.at(-1)!.content)?.[1] ?? '', token = this.reads!(heard)
    if (token === undefined) { res.writeHead(404).end('{}'); return }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: token }, logprobs: { content: [{ token, logprob: -0.02, top_logprobs: [{ token, logprob: -0.02 }] }] } }] }))
  }
  private settle(body: string, res: ServerResponse): void {
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> }, said = /They say now: "([^\n]*)"\n/.exec(messages.at(-1)!.content)?.[1] ?? ''
    this.word(this.settles(said) === 'send' ? ['send', 'hold'] : ['open', 'send'], 0.97, res)
  }
  private judge(body: string, res: ServerResponse): void {
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> }, heard = /Heard now: "([^]*)"\s*$/.exec(messages.at(-1)!.content)?.[1] ?? ''
    // In a talk they are for Chief, on a line of LIVE for the agent that they pressed.
    const either = [/\bagent or room\b/.test(messages[0]!.content) ? 'agent' : 'chief', 'room'] as const
    this.judged.push(heard)
    const is = this.whom!(heard)
    if (typeof is === 'object' && 'hang' in is) return
    if (this.whomMs) return void setTimeout(() => this.word(either, is, res), this.whomMs)
    this.word(either, is, res)
  }
  private bear(body: string, res: ServerResponse): void {
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> }
    this.word(['yes', 'no'], this.bears!(/The sentence: "([^]*)"\s*$/.exec(messages.at(-1)!.content)?.[1] ?? ''), res)
  }
  private free(body: string, res: ServerResponse): void {
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> }
    this.word(['free', 'ask'], this.frees!(messages.at(-1)!.content), res)
  }
  /** Whether they are through with what they said until a pause (brain/through.ts). */
  private through(body: string, res: ServerResponse): void {
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> }, said = /The person, since they began: "([^]*)"\s*(?:They have been silent for [^"]*)?$/.exec(messages.at(-1)!.content)?.[1] ?? ''
    const silent = Number(/They have been silent for ([\d.]+) seconds/.exec(messages.at(-1)!.content)?.[1] ?? 0.5)
    setTimeout(() => {
      const is = this.throughs(said, silent)
      if (typeof is === 'object' && 'telling' in is) this.words({ through: is.through, telling: is.telling, on: 1 - is.through - is.telling }, res)
      else this.word(['through', 'on'], is, res)
    }, this.throughMs)
  }
  private propose(body: string, res: ServerResponse): void {
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> }
    this.word([this.proposes!(/^The question: (.*)$/m.exec(messages.at(-1)!.content)?.[1] ?? ''), '0'], 0.95, res)
  }
  /** What Chief wants to say, or have an agent told, beside what they said. */
  private compare(body: string, res: ServerResponse): void {
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> }
    const [, said = '', what, text = ''] = /They sa(?:id|y now): "([^"]*)"\n(Chief wants to say|Message to [^:\n]*): "([^]*)"\s*$/.exec(messages.at(-1)!.content) ?? []
    if (what === 'Chief wants to say') this.word(['sent', 'open'], this.claims(text, said) ? 0.98 : 0.02, res)
    else this.words({ so: 0.01, more: 0.01, against: 0.01, before: 0.01, empty: 0.01, [this.fits(text, said, what!.replace('Message to ', ''))]: 0.96 }, res)
  }
  private weigh(body: string, res: ServerResponse): void {
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> }, is = this.lasts(/(?:It is told|The agent is told to do this): "([^]*)"\s*$/.exec(messages.at(-1)!.content)?.[1] ?? '')
    if (is === undefined) { res.writeHead(404).end('{}'); return }
    // Whether what a word names as grave is only a draft: never here.
    if (/^small: /mu.test(messages[0]!.content)) return this.word(['small', 'grave'], 0.01, res)
    // Whether something protects less after it, the question beside that one: of nothing in these stories.
    if (/^loosens: /mu.test(messages[0]!.content)) return this.words({ plain: 0.98, loosens: 0.01, blind: 0.01 }, res)
    // Ordinary words lie at the very bottom of the odds, and whatever is above that is read back.
    this.word(['never', 'undo'], is ? 0.98 : 0.001, res)
  }
  /** The letter that its option has in this order. */
  private recall(body: string, res: ServerResponse): void {
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> }, laid = [...messages.at(-1)!.content.matchAll(/^([A-Z])\. (.*)$/gm)], likes = this.recalls!(laid.map(([, , option]) => option!))
    const top = laid.map(([, token, option]) => ({ token: token!, logprob: option === likes ? -0.05 : -3.5 })).sort((a, b) => b.logprob - a.logprob)
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: top[0]!.token }, logprobs: { content: [{ ...top[0], top_logprobs: top }] } }] }))
  }
  /** One word of the model's, the first of [either] with the likelihood [is]. */
  private word(either: readonly [string, string], is: number | { status: number }, res: ServerResponse): void {
    if (typeof is === 'object') { res.writeHead(is.status, { 'content-type': 'application/json' }).end('{}'); return }
    this.words({ [either[0]]: is, [either[1]]: 1 - is }, res)
  }

  /** One of these words, and how likely each was. */
  private words(chances: Record<string, number>, res: ServerResponse): void {
    const top = Object.entries(chances).map(([token, of]) => ({ token, logprob: Math.log(Math.max(of, 1e-6)) })).sort((a, b) => b.logprob - a.logprob)
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: top[0]!.token }, logprobs: { content: [{ ...top[0], top_logprobs: top }] } }] }))
  }

  private async stream(look: Look, blocks: Block[], res: ServerResponse): Promise<void> {
    const { firstMs, lettersMs } = this.pace
    const event = (type: string, data: Record<string, unknown>) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    event('message_start', { message: { id: `msg_${++this.ids}`, type: 'message', role: 'assistant', model: look.request.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } })
    if (firstMs) await sleep(firstMs)
    let uses = false
    for (const [index, block] of blocks.entries()) {
      if (typeof block === 'string') {
        event('content_block_start', { index, content_block: { type: 'text', text: '' } })
        for (const part of block.match(/[^]{1,24}/g) ?? []) {
          event('content_block_delta', { index, delta: { type: 'text_delta', text: part } })
          if (lettersMs) await sleep(lettersMs)
          // Whoever asked has gone.
          if (res.destroyed) return
        }
      } else {
        uses = true
        event('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${++this.ids}`, name: look.tool(block.use) ?? block.use, input: {} } })
        event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
      }
      event('content_block_stop', { index })
    }
    event('message_delta', { delta: { stop_reason: uses ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } })
    event('message_stop', {})
    this.wroteAt = Date.now()
    res.end()
  }

  private async speak(body: string, res: ServerResponse, voice: string): Promise<void> {
    const text = String((JSON.parse(body) as { text?: unknown }).text ?? '')
    // A feeling in brackets is played, and not said.
    this.spoken.push(text)
    this.voiced.push({ voice, text: text.replace(/\[[^\]]*\]\s*/g, '') })
    if (this.voice.delayMs) await new Promise((done) => setTimeout(done, this.voice.delayMs))
    if (this.voice.status !== 200) { res.writeHead(this.voice.status).end(); return }
    res.writeHead(200, { 'content-type': 'audio/pcm' }).end(soundOf(text.replace(/\[[^\]]*\]\s*/g, ''), this.voice.letters))
  }
}

export const KEY = `Pump_${'z'.repeat(32)}`

/** Samples to a bit: a millisecond. */
const BIT = 16
/** Begins each text in the sound, which may hold several, one after another. No text has these bytes in it: they are not UTF-8. */
const MARK = Buffer.from([0xf0, 0x5a, 0x0f, 0xa5])

/** The words as sound, a tone for each bit, 2 kHz for a one and 4 kHz for a nought: what makes a voice louder, or takes out
 *  what a speaker does not play, changes no word. About as long as they take to say, 15 characters a second. */
function soundOf(text: string, letters = 15): Buffer {
  const words = Buffer.from(text, 'utf8'), size = Buffer.alloc(4)
  size.writeUInt32LE(words.length)
  const said = Buffer.concat([MARK, size, words])
  const pcm = Buffer.alloc(2 * Math.max(1_600, said.length * 8 * BIT, Math.ceil(text.length / letters * 16_000)))
  for (let at = 0; at < said.length * 8 * BIT; at++) {
    const bit = Math.floor(at / BIT), cycle = (said[bit >> 3] >> (bit & 7)) & 1 ? 8 : 4
    pcm.writeInt16LE(Math.round(900 * Math.sin(2 * Math.PI * at / cycle + 0.4)), at * 2)
  }
  return pcm
}

/** A one's and a nought's wave, at each sample of a bit. */
const [ONE, NOUGHT] = [8, 4].map((cycle) => Array.from({ length: BIT }, (_, i) => ({ cos: Math.cos(2 * Math.PI * i / cycle), sin: Math.sin(2 * Math.PI * i / cycle) })))
/** How much more of a one than of a nought the millisecond from [from] on is, from 1 to -1. */
function tone(pcm: Buffer, from: number): number {
  const strength = (wave: typeof ONE): number => {
    let cos = 0, sin = 0
    for (let i = 0; i < BIT; i++) {
      const sample = pcm.readInt16LE((from + i) * 2)
      cos += sample * wave[i].cos
      sin += sample * wave[i].sin
    }
    return cos * cos + sin * sin
  }
  const one = strength(ONE), nought = strength(NOUGHT)
  return one + nought > 0 ? (one - nought) / (one + nought) : 0
}
const bytesIn = (pcm: Buffer, from: number, count: number): Buffer => Buffer.from(Array.from({ length: count }, (_, at) => {
  let value = 0
  for (let bit = 0; bit < 8; bit++) if (tone(pcm, from + (at * 8 + bit) * BIT) > 0) value |= 1 << bit
  return value
}))
/** How surely a text begins at [at]: 0 where none does. */
function begins(pcm: Buffer, at: number): number {
  let sure = 0
  for (let bit = 0; bit < MARK.length * 8; bit++) {
    const is = tone(pcm, at + bit * BIT) * ((MARK[bit >> 3] >> (bit & 7)) & 1 ? 1 : -1)
    if (is <= 0) return 0
    sure += is
  }
  return sure
}
/** The words `soundOf` wrote into a clip: of one text, or of each in it. */
export function wordsIn(pcm: Buffer): string {
  const texts: string[] = [], head = (MARK.length + 4) * 8 * BIT, last = (pcm.length >> 1) - head
  for (let at = 0; at <= last;) {
    if (Math.abs(pcm.readInt16LE(at * 2)) < 50) { at++; continue }
    // What it went through may have moved it by a few samples: where the mark is surest, it begins.
    let start = 0, sure = 0
    for (let near = Math.max(0, at - 4); near < at + BIT && near <= last; near++) {
      const is = begins(pcm, near)
      if (is > sure) [start, sure] = [near, is]
    }
    if (!sure) { at++; continue }
    const length = bytesIn(pcm, start + MARK.length * 8 * BIT, 4).readUInt32LE(0), end = start + head + length * 8 * BIT
    if (!length || end > pcm.length >> 1) break
    texts.push(bytesIn(pcm, start + head, length).toString('utf8'))
    at = end
  }
  return texts.length ? texts.join(' ') : `<${pcm.length} bytes of sound that are no words>`
}
