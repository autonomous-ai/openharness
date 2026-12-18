import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentClientError } from '../agentClient/daemon.js'
import { ChatLinks, ChatUnavailable, type ChatLinksDeps } from './chatLinks.js'
import type { ToolLinkHandlers } from './toolLink.js'

type Payload = Record<string, unknown>

/** A chat line to the daemon as the test sees it: what Share sent on it, and the daemon's side through its handlers. */
class FakeLink {
  sent: Array<[string, Payload]> = []
  closed = 0
  private ended = false
  /** How the daemon answers a watch; null: it never does. */
  constructor(readonly daemon: ToolLinkHandlers, public watchAnswer: Payload | null) {}
  send = vi.fn((type: string, payload: Payload): boolean => {
    if (this.ended) return false
    this.sent.push([type, payload])
    // The daemon answers a watch as the core does (core/toolWatches.ts), after Share's send returns.
    const answer = this.watchAnswer
    if (type === 'agents_watch' && answer) queueMicrotask(() => this.daemon.frame('agents_watch_result', { requestId: payload.requestId, ...answer }))
    return true
  })
  close = vi.fn((): void => { this.closed++; this.ended = true })
  /** The agents its last watch named. */
  watched(): unknown { return this.sent.findLast(([type]) => type === 'agents_watch')?.[1].agentIds }
  /** The id Share gave its last request of [type]. */
  idOf(type: string): string { return this.sent.findLast(([sent]) => sent === type)![1].requestId as string }
  /** The daemon ends the line: it restarted. */
  lose(): void { this.ended = true; this.daemon.closed('The connection to Harness closed.') }
}

function setup(watchAnswer: Payload | null = { ok: true }) {
  const links: FakeLink[] = []
  const deps = {
    connect: vi.fn(async (handlers: ToolLinkHandlers) => { const link = new FakeLink(handlers, watchAnswer); links.push(link); return link }),
    heard: vi.fn<ChatLinksDeps['heard']>(),
    measure: vi.fn<ChatLinksDeps['measure']>(),
  }
  return { chat: new ChatLinks(deps), links, ...deps }
}
type Setup = ReturnType<typeof setup>

/** The next connect waits until the test lets it open. */
function holdConnect(t: Setup): () => void {
  let open!: () => void
  t.connect.mockImplementationOnce((handlers) => new Promise((resolve) => {
    open = () => { const link = new FakeLink(handlers, { ok: true }); t.links.push(link); resolve(link) }
  }))
  return () => open()
}

const unreachable = () => new AgentClientError('DAEMON_UNREACHABLE', 'Harness is not running in /private/harness-data.')
/** Everything queued so far has run: connects, sends and the daemon's answers. */
const settled = () => new Promise((resolve) => setImmediate(resolve))
/** Whether [promise] has settled, without waiting on it. */
function watching(promise: Promise<unknown>): { done: boolean } {
  const state = { done: false }
  promise.then(() => { state.done = true }, () => { state.done = true })
  return state
}
const nine = [...Array(9).keys()].map((n) => `agent-${n + 1}`)

afterEach(() => { vi.useRealTimers() })

describe("Share's chat links", () => {
  describe('requests', () => {
    it('answers each request by its id, whatever the type of the reply', async () => {
      const t = setup()
      const page = t.chat.request('session_get', { sessionId: 's1', limit: 1 })
      const list = t.chat.request('sessions_list', { agentId: 'agent-1' })
      await settled()
      expect(t.connect).toHaveBeenCalledTimes(1)
      const link = t.links[0]
      const [pageId, listId] = link.sent.map(([, payload]) => payload.requestId)
      expect(link.sent).toEqual([
        ['session_get', { sessionId: 's1', limit: 1, requestId: pageId }],
        ['sessions_list', { agentId: 'agent-1', requestId: listId }],
      ])
      expect(pageId).not.toBe(listId)

      // Answered out of order, and one by a reply of another type.
      link.daemon.frame('error', { requestId: listId, error: 'UNSUPPORTED' })
      link.daemon.frame('session_get_result', { requestId: pageId, events: [], hasMore: false })
      await expect(list).resolves.toEqual({ requestId: listId, error: 'UNSUPPORTED' })
      await expect(page).resolves.toEqual({ requestId: pageId, events: [], hasMore: false })
    })

    it('closes a line once nothing waits on it and it watches no agent', async () => {
      const t = setup()
      const page = t.chat.request('session_get', {})
      await settled()
      expect(t.links[0].closed).toBe(0)
      t.links[0].daemon.frame('session_get_result', { requestId: t.links[0].idOf('session_get') })
      await page
      expect(t.links[0].closed).toBe(1)

      void t.chat.request('session_get', {})
      await settled()
      expect(t.connect).toHaveBeenCalledTimes(2)
      expect(t.links[1].sent.map(([type]) => type)).toEqual(['session_get'])
    })

    it('gives up on a request after 20 s, and its line closes', async () => {
      vi.useFakeTimers()
      const t = setup()
      const page = t.chat.request('session_get', {})
      const state = watching(page)
      await vi.advanceTimersByTimeAsync(19_999)
      expect(state.done).toBe(false)
      expect(t.links[0].closed).toBe(0)

      await vi.advanceTimersByTimeAsync(1)
      await expect(page).rejects.toBeInstanceOf(ChatUnavailable)
      expect(t.links[0].closed).toBe(1)
      // An answer after it goes nowhere.
      t.links[0].daemon.frame('session_get_result', { requestId: t.links[0].idOf('session_get') })
      expect(vi.getTimerCount()).toBe(0)
    })

    it('gives up on a request after the time its caller has left, and its line closes', async () => {
      vi.useFakeTimers()
      const t = setup()
      const page = t.chat.request('session_get', {}, 3_000)
      const state = watching(page)
      await vi.advanceTimersByTimeAsync(2_999)
      expect(state.done).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      expect(state.done).toBe(true)
      await expect(page).rejects.toBeInstanceOf(ChatUnavailable)
      expect(t.links[0].closed).toBe(1)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('fails what waits on a line the daemon ended', async () => {
      const t = setup()
      const page = t.chat.request('session_get', {})
      await settled()
      t.links[0].lose()
      await expect(page).rejects.toBeInstanceOf(ChatUnavailable)
      expect(t.measure.mock.calls).toEqual([['tool_link_lost']])
      // It watched no agent: no line opens again.
      await settled()
      expect(t.connect).toHaveBeenCalledTimes(1)
    })

    it('fails every request waiting on a line that did not open, said once by its code alone', async () => {
      vi.useFakeTimers()
      const t = setup()
      t.connect.mockRejectedValueOnce(unreachable())
      const first = t.chat.request('session_get', {})
      const second = t.chat.request('session_get', {})
      const reason = await first.catch((error: unknown) => error)
      expect(reason).toBeInstanceOf(ChatUnavailable)
      // The daemon's words name its data folder.
      expect((reason as Error).message).not.toContain('harness-data')
      await expect(second).rejects.toBeInstanceOf(ChatUnavailable)
      expect(t.connect).toHaveBeenCalledTimes(1)
      expect(t.measure.mock.calls).toEqual([['tool_link_failed DAEMON_UNREACHABLE']])
      // It watched no agent: nothing is tried again.
      expect(vi.getTimerCount()).toBe(0)
    })

    it('says a failure that is not Harness\'s own as UNKNOWN', async () => {
      const t = setup()
      t.connect.mockRejectedValueOnce(new Error('EACCES /private/harness-data'))
      await expect(t.chat.watch('agent-1')).resolves.toBe(false)
      expect(t.measure.mock.calls).toEqual([['tool_link_failed UNKNOWN']])
      t.chat.stop()
    })
  })

  describe('watches', () => {
    it('watches nine agents on two lines, eight on the first, and closes a line its last agent leaves', async () => {
      const t = setup()
      await expect(Promise.all(nine.map((id) => t.chat.watch(id)))).resolves.toEqual(Array(9).fill(true))
      expect(t.connect).toHaveBeenCalledTimes(2)
      // Each line is told its whole set once, as it opens.
      expect(t.links[0].sent).toEqual([['agents_watch', { agentIds: nine.slice(0, 8), requestId: expect.any(String) }]])
      expect(t.links[1].sent).toEqual([['agents_watch', { agentIds: ['agent-9'], requestId: expect.any(String) }]])

      t.chat.unwatch('agent-9')
      expect(t.links[1].closed).toBe(1)
      expect(t.links[0].closed).toBe(0)
    })

    it('tells a line its whole set at each change, and puts a new agent on the first line with room', async () => {
      const t = setup()
      await Promise.all(nine.map((id) => t.chat.watch(id)))
      t.chat.unwatch('agent-3')
      await settled()
      const seven = nine.slice(0, 8).filter((id) => id !== 'agent-3')
      expect(t.links[0].watched()).toEqual(seven)

      await expect(t.chat.watch('agent-10')).resolves.toBe(true)
      expect(t.connect).toHaveBeenCalledTimes(2)
      expect(t.links[0].watched()).toEqual([...seven, 'agent-10'])
      expect(t.links[1].watched()).toEqual(['agent-9'])
    })

    it('tells a line opening its set once, as it opens', async () => {
      const t = setup()
      const open = holdConnect(t)
      const one = t.chat.watch('agent-1')
      const two = t.chat.watch('agent-2')
      expect(t.connect).toHaveBeenCalledTimes(1)
      open()
      await expect(Promise.all([one, two])).resolves.toEqual([true, true])
      expect(t.links[0].sent).toEqual([['agents_watch', { agentIds: ['agent-1', 'agent-2'], requestId: expect.any(String) }]])
    })

    it('watches an agent once, however often it is asked', async () => {
      const t = setup()
      await t.chat.watch('agent-1')
      await expect(t.chat.watch('agent-1')).resolves.toBe(true)
      expect(t.connect).toHaveBeenCalledTimes(1)
      expect(t.links[0].watched()).toEqual(['agent-1'])
    })

    it('sends nothing for an agent unwatched while its line opens, and closes the line', async () => {
      const t = setup()
      const open = holdConnect(t)
      const watched = t.chat.watch('agent-1')
      t.chat.unwatch('agent-1')
      open()
      await expect(watched).resolves.toBe(false)
      expect(t.links[0].sent).toEqual([])
      expect(t.links[0].closed).toBe(1)
    })

    it('ends the watch of a line a request still waits on, and closes it once answered', async () => {
      const t = setup()
      await t.chat.watch('agent-1')
      const page = t.chat.request('session_get', {})
      await settled()
      t.chat.unwatch('agent-1')
      await settled()
      const link = t.links[0]
      expect(link.watched()).toEqual([])
      expect(link.closed).toBe(0)

      link.daemon.frame('session_get_result', { requestId: link.idOf('session_get') })
      await page
      expect(link.closed).toBe(1)
    })

  })

  describe('a refused watch', () => {
    const tells = (link: FakeLink) => link.sent.filter(([type]) => type === 'agents_watch').length

    it('says false, is counted by its code alone, and is told again 1 s later, then 2 s, until the daemon takes it', async () => {
      vi.useFakeTimers()
      const t = setup({ error: 'TOO_MANY', message: 'At most 64 watches at once.' })
      const watched = t.chat.watch('agent-1')
      await vi.advanceTimersByTimeAsync(0)
      await expect(watched).resolves.toBe(false)
      const link = t.links[0]
      expect(t.measure.mock.calls).toEqual([['chat_watch_refused TOO_MANY']])
      await vi.advanceTimersByTimeAsync(999)
      expect(tells(link)).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(tells(link)).toBe(2)

      link.watchAnswer = { ok: true }
      await vi.advanceTimersByTimeAsync(2_000)
      expect(tells(link)).toBe(3)
      expect(link.watched()).toEqual(['agent-1'])
      expect(t.measure).toHaveBeenCalledTimes(2)
      // Taken: tried no more.
      await vi.advanceTimersByTimeAsync(600_000)
      expect(tells(link)).toBe(3)
      expect(vi.getTimerCount()).toBe(0)

      // Refused again later, it is tried from 1 s again.
      link.watchAnswer = { error: 'TOO_MANY' }
      void t.chat.watch('agent-2')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(tells(link)).toBe(5)
      t.chat.stop()
    })

    it('keeps one try pending for a line, however often it is refused meanwhile', async () => {
      vi.useFakeTimers()
      const t = setup({ error: 'TOO_MANY' })
      void t.chat.watch('agent-1')
      await vi.advanceTimersByTimeAsync(500)
      void t.chat.watch('agent-2')
      await vi.advanceTimersByTimeAsync(0)
      expect(t.measure).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(1)
      t.chat.stop()
    })

    it("is tried six times at most, later each time, then at its line's next change", async () => {
      vi.useFakeTimers()
      // A reply that names no code is counted UNKNOWN.
      const t = setup({})
      void t.chat.watch('agent-1')
      await vi.advanceTimersByTimeAsync(0)
      const link = t.links[0]
      const sent = [tells(link)]
      for (const wait of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]) {
        await vi.advanceTimersByTimeAsync(wait)
        sent.push(tells(link))
      }
      expect(sent).toEqual([1, 2, 3, 4, 5, 6, 7])
      await vi.advanceTimersByTimeAsync(600_000)
      expect(tells(link)).toBe(7)
      expect(vi.getTimerCount()).toBe(0)
      expect(t.measure.mock.calls).toEqual(Array(7).fill(['chat_watch_refused UNKNOWN']))

      link.watchAnswer = { ok: true }
      const two = t.chat.watch('agent-2')
      await vi.advanceTimersByTimeAsync(0)
      await expect(two).resolves.toBe(true)
      expect(link.watched()).toEqual(['agent-1', 'agent-2'])
    })

    it('counts a watch the daemon did not answer, tries it again, and stops once the line watches no agent', async () => {
      vi.useFakeTimers()
      const t = setup(null)
      void t.chat.watch('agent-1')
      await vi.advanceTimersByTimeAsync(20_000)
      expect(t.measure.mock.calls).toEqual([['chat_watch_refused UNANSWERED']])
      await vi.advanceTimersByTimeAsync(1_000)
      expect(tells(t.links[0])).toBe(2)

      await vi.advanceTimersByTimeAsync(20_000)
      t.chat.unwatch('agent-1')
      expect(t.links[0].closed).toBe(1)
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('pushes', () => {
    it("tells heard each of the daemon's chat pushes, by its agent", async () => {
      const t = setup()
      await t.chat.watch('agent-1')
      await t.chat.watch('agent-2')
      const link = t.links[0]
      link.daemon.frame('agent_activity', { agentId: 'agent-1', state: 'working' })
      link.daemon.frame('turn_ended', { agentId: 'agent-2', state: 'idle' })
      link.daemon.frame('commander_question', { agentId: 'agent-1', requestId: 'q1' })
      link.daemon.frame('commander_question_close', { agentId: 'agent-1', requestId: 'q1' })
      expect(t.heard.mock.calls).toEqual([
        ['agent-1', 'agent_activity', { agentId: 'agent-1', state: 'working' }],
        ['agent-2', 'turn_ended', { agentId: 'agent-2', state: 'idle' }],
        ['agent-1', 'commander_question', { agentId: 'agent-1', requestId: 'q1' }],
        ['agent-1', 'commander_question_close', { agentId: 'agent-1', requestId: 'q1' }],
      ])
    })

    it('sends nowhere a reply nobody waits for, a push of an agent the line no longer watches, other pushes and bytes', async () => {
      const t = setup()
      await t.chat.watch('agent-1')
      await t.chat.watch('agent-2')
      t.chat.unwatch('agent-2')
      const link = t.links[0]
      // Pushed before the daemon took the smaller set.
      link.daemon.frame('agent_activity', { agentId: 'agent-2', state: 'working' })
      link.daemon.frame('session_get_result', { requestId: 'chat-nobody', events: [] })
      link.daemon.frame('agent_synced', { agentId: 'agent-1' })
      link.daemon.frame('agent_activity', { state: 'working' })
      link.daemon.binary(new Uint8Array([1, 2, 3]))
      expect(t.heard).not.toHaveBeenCalled()
    })

    it("never takes a question's own id for the answer to a request", async () => {
      const t = setup()
      await t.chat.watch('agent-1')
      const page = t.chat.request('session_get', {})
      const state = watching(page)
      await settled()
      const link = t.links[0]
      const id = link.idOf('session_get')
      link.daemon.frame('commander_question', { agentId: 'agent-1', requestId: id })
      await settled()
      expect(state.done).toBe(false)
      expect(t.heard).toHaveBeenCalledWith('agent-1', 'commander_question', { agentId: 'agent-1', requestId: id })

      link.daemon.frame('session_get_result', { requestId: id, events: [] })
      await expect(page).resolves.toEqual({ requestId: id, events: [] })
    })
  })

  describe('a lost line', () => {
    it('watches its agents again on one new line, at once', async () => {
      const t = setup()
      await t.chat.watch('agent-1')
      await t.chat.watch('agent-2')
      t.links[0].lose()
      await settled()
      expect(t.measure.mock.calls).toEqual([['tool_link_lost']])
      expect(t.connect).toHaveBeenCalledTimes(2)
      expect(t.links[1].watched()).toEqual(['agent-1', 'agent-2'])

      t.links[1].daemon.frame('turn_ended', { agentId: 'agent-2', state: 'idle' })
      expect(t.heard).toHaveBeenCalledWith('agent-2', 'turn_ended', { agentId: 'agent-2', state: 'idle' })
    })

    it('says false for a watch whose line ended before the daemon answered', async () => {
      const t = setup(null)
      const watched = t.chat.watch('agent-1')
      await settled()
      t.links[0].lose()
      await expect(watched).resolves.toBe(false)
      await settled()
      expect(t.links[1].watched()).toEqual(['agent-1'])
      // Not refused: its agents went on the new line.
      expect(t.measure.mock.calls).toEqual([['tool_link_lost']])
    })

    it('gives its agents to the next line the pool opens when the new one fails to open', async () => {
      const t = setup()
      await t.chat.watch('agent-1')
      t.connect.mockRejectedValueOnce(unreachable())
      t.links[0].lose()
      await settled()
      expect(t.measure.mock.calls).toEqual([['tool_link_lost'], ['tool_link_failed DAEMON_UNREACHABLE']])
      await settled()
      expect(t.connect).toHaveBeenCalledTimes(2)

      void t.chat.request('session_get', {})
      await settled()
      expect(t.connect).toHaveBeenCalledTimes(3)
      expect(t.links[1].watched()).toEqual(['agent-1'])
      expect(t.links[1].sent.map(([type]) => type).sort()).toEqual(['agents_watch', 'session_get'])
    })

    it("watches its agents again a second later when the new line fails to open", async () => {
      vi.useFakeTimers()
      const t = setup()
      const watched = t.chat.watch('agent-1')
      await vi.advanceTimersByTimeAsync(0)
      await watched
      t.connect.mockRejectedValueOnce(unreachable())
      t.links[0].lose()
      await vi.advanceTimersByTimeAsync(0)
      expect(t.connect).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(999)
      expect(t.connect).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(t.connect).toHaveBeenCalledTimes(3)
      expect(t.links[1].watched()).toEqual(['agent-1'])
    })

    it("tries its agents' new line six times at most, later each time, then at the pool's next use", async () => {
      vi.useFakeTimers()
      const t = setup()
      void t.chat.watch('agent-1')
      await vi.advanceTimersByTimeAsync(0)
      for (let n = 0; n < 7; n++) t.connect.mockRejectedValueOnce(unreachable())
      t.links[0].lose()
      await vi.advanceTimersByTimeAsync(0)
      const opens = [t.connect.mock.calls.length]
      for (const wait of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]) {
        await vi.advanceTimersByTimeAsync(wait)
        opens.push(t.connect.mock.calls.length)
      }
      expect(opens).toEqual([2, 3, 4, 5, 6, 7, 8])
      await vi.advanceTimersByTimeAsync(600_000)
      expect(t.connect).toHaveBeenCalledTimes(8)
      expect(vi.getTimerCount()).toBe(0)

      const page = t.chat.request('session_get', {})
      await vi.advanceTimersByTimeAsync(0)
      expect(t.links[1].watched()).toEqual(['agent-1'])

      // The daemon is back: a later loss gets its tries afresh.
      t.connect.mockRejectedValueOnce(unreachable())
      t.links[1].lose()
      await expect(page).rejects.toBeInstanceOf(ChatUnavailable)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.connect).toHaveBeenCalledTimes(11)
      expect(t.links[2].watched()).toEqual(['agent-1'])
    })

    it('puts every agent left waiting on the next lines, eight a line, with one try for them all', async () => {
      vi.useFakeTimers()
      const t = setup()
      const watched = Promise.all(nine.map((id) => t.chat.watch(id)))
      await vi.advanceTimersByTimeAsync(0)
      await watched
      t.connect.mockRejectedValueOnce(unreachable()).mockRejectedValueOnce(unreachable())
      t.links[0].lose()
      t.links[1].lose()
      await vi.advanceTimersByTimeAsync(0)
      expect(t.connect).toHaveBeenCalledTimes(4)
      expect(vi.getTimerCount()).toBe(1)

      void t.chat.request('session_get', {})
      await vi.advanceTimersByTimeAsync(0)
      expect(t.connect).toHaveBeenCalledTimes(6)
      expect(t.links[2].watched()).toEqual(nine.slice(0, 8))
      expect(t.links[3].watched()).toEqual(['agent-9'])
    })

    it('does not watch again an agent unwatched while it waited for a line', async () => {
      const t = setup()
      await t.chat.watch('agent-1')
      t.connect.mockRejectedValueOnce(unreachable())
      t.links[0].lose()
      await settled()
      t.chat.unwatch('agent-1')

      void t.chat.request('session_get', {})
      await settled()
      expect(t.links[1].sent.map(([type]) => type)).toEqual(['session_get'])
    })
  })

  describe('post', () => {
    it('sends a message with nothing to wait for, and closes a line kept for nothing else', async () => {
      const t = setup()
      await expect(t.chat.post('message', { agentId: 'agent-1', content: 'run the tests' })).resolves.toBe('sent')
      expect(t.links[0].sent).toEqual([['message', { agentId: 'agent-1', content: 'run the tests' }]])
      expect(t.links[0].closed).toBe(1)
    })

    it('goes on a line already open, and keeps it', async () => {
      const t = setup()
      await t.chat.watch('agent-1')
      await expect(t.chat.post('message', { agentId: 'agent-1', content: 'hi' })).resolves.toBe('sent')
      expect(t.connect).toHaveBeenCalledTimes(1)
      expect(t.links[0].sent.at(-1)).toEqual(['message', { agentId: 'agent-1', content: 'hi' }])
      expect(t.links[0].closed).toBe(0)
    })

    it('says unavailable when no line opens, or the line cannot take it', async () => {
      const t = setup()
      t.connect.mockRejectedValueOnce(unreachable())
      await expect(t.chat.post('message', { agentId: 'agent-1', content: 'hi' })).resolves.toBe('unavailable')

      await t.chat.watch('agent-1')
      t.links[0].send.mockReturnValueOnce(false)
      await expect(t.chat.post('message', { agentId: 'agent-1', content: 'hi' })).resolves.toBe('unavailable')
    })

    it('sends nothing once its sender may no longer send, asked as the line opens, and says so', async () => {
      const t = setup()
      const open = holdConnect(t)
      let may = true
      const posted = t.chat.post('message', { agentId: 'agent-1', content: 'hi' }, () => may)
      // A revoke lands while the line opens.
      may = false
      open()
      await expect(posted).resolves.toBe('withdrawn')
      expect(t.links[0].sent).toEqual([])
      expect(t.links[0].closed).toBe(1)

      // Asked on a line already open too, and only then: a sender that may send by then sends.
      await t.chat.watch('agent-1')
      await expect(t.chat.post('message', { agentId: 'agent-1', content: 'hi' }, () => false)).resolves.toBe('withdrawn')
      expect(t.links[1].sent.map(([type]) => type)).toEqual(['agents_watch'])
      may = false
      const late = t.chat.post('message', { agentId: 'agent-1', content: 'hi' }, () => may)
      may = true
      await expect(late).resolves.toBe('sent')
    })
  })

  describe('stop', () => {
    it('closes every line, fails what waits and holds no timer', async () => {
      vi.useFakeTimers()
      const t = setup()
      const watched = t.chat.watch('agent-1')
      await vi.advanceTimersByTimeAsync(0)
      await expect(watched).resolves.toBe(true)
      const page = t.chat.request('session_get', {})
      await vi.advanceTimersByTimeAsync(0)

      t.chat.stop()
      expect(t.links[0].closed).toBe(1)
      await expect(page).rejects.toBeInstanceOf(ChatUnavailable)
      expect(vi.getTimerCount()).toBe(0)

      await expect(t.chat.request('session_get', {})).rejects.toBeInstanceOf(ChatUnavailable)
      await expect(t.chat.watch('agent-2')).resolves.toBe(false)
      await expect(t.chat.post('message', { agentId: 'agent-1', content: 'hi' })).resolves.toBe('unavailable')
      expect(t.connect).toHaveBeenCalledTimes(1)
    })

    it('tries no watch again once stopped', async () => {
      vi.useFakeTimers()
      const refused = setup({ error: 'TOO_MANY' })
      void refused.chat.watch('agent-1')
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(1)
      refused.chat.stop()
      expect(vi.getTimerCount()).toBe(0)

      const left = setup()
      void left.chat.watch('agent-1')
      await vi.advanceTimersByTimeAsync(0)
      left.connect.mockRejectedValueOnce(unreachable())
      left.links[0].lose()
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(1)
      left.chat.stop()
      expect(vi.getTimerCount()).toBe(0)

      // A new line for a lost line's agents fails after the stop.
      const late = setup()
      void late.chat.watch('agent-1')
      await vi.advanceTimersByTimeAsync(0)
      let fail!: () => void
      late.connect.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = () => reject(unreachable()) }))
      late.links[0].lose()
      late.chat.stop()
      fail()
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('closes a line still opening when it opens, and sends nothing on it', async () => {
      const t = setup()
      const open = holdConnect(t)
      const page = t.chat.request('session_get', {})
      t.chat.stop()
      await expect(page).rejects.toBeInstanceOf(ChatUnavailable)
      open()
      await settled()
      expect(t.links[0].closed).toBe(1)
      expect(t.links[0].sent).toEqual([])
    })
  })
})
