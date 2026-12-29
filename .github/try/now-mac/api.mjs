import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'
const PORT = +process.argv[2], LOG = process.argv[3]
let n = 0
const STUB = `bash -c 'trap "" TERM HUP INT; while true; do sleep 1.5; done'`
const CMD = { TOOLRUN: ['sleep 0.2'], TOOLSIX: ['sleep 6'], RUNBG: ['sleep 298', 1], SHORTBG: ['sleep 4', 1], STUBFG: [STUB], STUBBG: [STUB, 1] }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const log = o => appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + '\n')
const textOf = c => typeof c === 'string' ? c : (c ?? []).filter(x => x.text).map(x => x.text).join('\n')
function decide(txt) {
  const hits = [...txt.matchAll(/\b(ASKPERM|ASKQ|RUNSLEEP|STREAMTEXT|SLOWTURN|TOOLRUN|TOOLSIX|RUNBG|SHORTBG|SUBAGFG|SUBAGBG|STUBFG|STUBBG|PLAIN|TOOLS|LOOPTOOLS|Continue where you left off)\b/g)].map(m => m[1])
  return hits.at(-1)?.replace(/^Continue.*/, 'GOON') ?? 'PLAIN'
}
createServer((req, res) => {
  let b = ''
  req.on('data', c => b += c)
  req.on('end', async () => {
    let body; try { body = JSON.parse(b) } catch { body = null }
    const id = ++n
    const closed = { v: false }; res.on('close', () => { closed.v = !res.writableEnded; if (closed.v) log({ id, clientClosed: true }) })
    const isClaude = req.url.startsWith('/v1/messages'), isCodex = req.url.endsWith('/responses')
    if (isClaude && req.url.includes('count_tokens')) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":100}')
    if (!isClaude && !isCodex) { log({ id, url: req.method + ' ' + req.url }); return res.writeHead(404, { 'content-type': 'application/json' }).end('{}') }
    const acct = req.headers['x-acct'] ?? '?', marks = {}; for (const [m] of JSON.stringify(body.messages ?? body.input ?? []).matchAll(/MSGMARK\w+/g)) marks[m] = (marks[m] ?? 0) + 1
    const send = (type, o) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`)
    if (isClaude) {
      const main = (body.tools ?? []).some(t => t.name === 'Bash')
      const msgs = body.messages
      const last = msgs.findLast(m => m.role === 'user')
      const hasResult = Array.isArray(last?.content) && last.content.some(c => c.type === 'tool_result')
      const typed = (Array.isArray(last?.content) ? last.content.filter(c => c.type === 'text').map(c => c.text) : [String(last?.content ?? '')]).filter(t => !t.startsWith('<system-reminder>')).join('\n')
      const what = !main ? 'SIDE' : hasResult && !typed.match(/ASKPERM|ASKQ|RUNSLEEP|STREAMTEXT|SLOWTURN|TOOLRUN|TOOLSIX|RUNBG|SHORTBG|SUBAGFG|SUBAGBG|STUBFG|STUBBG|LOOPTOOLS|MSGMARK|Continue where you left off/) ? 'AFTER_TOOL' : decide(typed)
      log({ id, acct, marks, engine: 'claude', main, what, stream: body.stream, nmsgs: msgs.length, tail: main ? msgs.slice(-7) : msgs.slice(-1).map(m => JSON.stringify(m).slice(0, 300)), ...(id < 3 && main ? { tools: body.tools.map(t => t.name) } : {}) })
      const looping = what === 'LOOPTOOLS' || what === 'AFTER_TOOL' && decide(msgs.filter(m => m.role === 'user').map(m => textOf(m.content)).join('\n')) === 'LOOPTOOLS'
      if (what === 'SLOWTURN') { await sleep(100000); if (closed.v) return }
      const usage = { input_tokens: 100, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
      const head = { id: 'msg_fake' + id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage }
      if (!body.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...head, content: [{ type: 'text', text: 'side' }], stop_reason: 'end_turn' }))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      send('message_start', { message: head })
      const text = async (parts, gap) => {
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
        for (const p of parts) { if (closed.v) return; send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: p } }); if (gap) await sleep(gap) }
        send('content_block_stop', { index: 0 })
      }
      const tool = (name, input) => {
        send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'toolu_fake' + id + 'x' + Date.now(), name, input: {} } })
        send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } })
        send('content_block_stop', { index: 0 })
      }
      let stop = 'end_turn'
      if (what === 'ASKPERM') { tool('Bash', { command: 'touch /tmp/perm-marker', description: 'Make a marker' }); stop = 'tool_use' }
      else if (what === 'RUNSLEEP') { tool('Bash', { command: 'sleep 299', description: 'Wait' }); stop = 'tool_use' }
      else if (looping) { tool('Bash', { command: 'echo loop ' + id, description: 'Made-up command' }); stop = 'tool_use' }
      else if (CMD[what]) { tool('Bash', { command: CMD[what][0], description: 'Made-up command', ...(CMD[what][1] ? { run_in_background: true } : {}) }); stop = 'tool_use' }
      else if (what === 'SUBAGFG' || what === 'SUBAGBG') { tool('Agent', { description: 'Made-up helper', prompt: 'RUNSLEEP please', subagent_type: 'general-purpose', run_in_background: what === 'SUBAGBG' }); stop = 'tool_use' }
      else if (what === 'ASKQ') { tool('AskUserQuestion', { questions: [{ question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: 'A red one' }, { label: 'Blue', description: 'A blue one' }] }] }); stop = 'tool_use' }
      else if (what === 'STREAMTEXT') await text(Array.from({ length: 400 }, (_, i) => `word${i} ` + (i % 12 === 11 ? '\n\n' : '')), 250)
      else if (what === 'SLOWTURN') { await text(['Slow answer ' + id]) }
      else await text([(what === 'GOON' ? 'Went on, reply number ' : 'Reply number ') + id + '.', ...what === 'GOON' && process.env.SLOWGO ? Array.from({ length: 12 }, (_, i) => ' on' + i) : []], what === 'GOON' && process.env.SLOWGO ? 250 : 0)
      if (closed.v) return
      send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } })
      send('message_stop', {})
      return res.end()
    }
    const inp = body.input ?? []
    const main = (body.tools ?? []).length > 0 || inp.some(i => i.type === 'additional_tools')
    const last = inp.findLast(i => i.type !== 'additional_tools' && i.role !== 'developer')
    const isOut = /_call_output$/.test(last?.type ?? '')
    const what = !main ? 'SIDE' : isOut ? 'AFTER_TOOL' : decide(textOf(last?.content))
    log({ id, acct, marks, engine: 'codex', main, what, nmsgs: inp.length, tail: inp.filter(i => i.type !== 'additional_tools' && (i.role !== 'developer' || JSON.stringify(i).includes('turn_aborted'))).slice(-8) })
    if (what === 'SLOWTURN') { await sleep(100000); if (closed.v) return }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const response = { id: 'resp_' + id, object: 'response', created_at: Math.floor(Date.now() / 1000), model: body.model, status: 'in_progress', output: [] }
    const USAGE = { input_tokens: 1000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 1050 }
    send('response.created', { response })
    let item
    const names = JSON.stringify(body.tools ?? [])
    const cmd = c => names.includes('"exec_command"') ? { type: 'function_call', id: 'fc_' + id, call_id: 'call_' + id + '_' + Date.now(), name: 'exec_command', arguments: JSON.stringify({ cmd: c, yield_time_ms: 30000 }) }
      : { type: 'function_call', id: 'fc_' + id, call_id: 'call_' + id + '_' + Date.now(), name: 'shell_command', arguments: JSON.stringify({ command: c, timeout_ms: 600000 }) }
    const msg = async (parts, gap) => {
      const mid = 'msg_' + id
      send('response.output_item.added', { output_index: 0, item: { type: 'message', id: mid, role: 'assistant', status: 'in_progress', content: [] } })
      let full = ''
      for (const p of parts) { if (closed.v) return null; full += p; send('response.output_text.delta', { output_index: 0, content_index: 0, item_id: mid, delta: p }); if (gap) await sleep(gap) }
      return { type: 'message', id: mid, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: full, annotations: [] }] }
    }
    const js = c => ({ type: 'custom_tool_call', id: 'ctc_' + id, call_id: 'call_' + id + '_' + Date.now(), name: 'exec', status: 'completed', input: c })
    const nested = (n, a) => js(`text(JSON.stringify(await tools.${n}(${JSON.stringify(a)})))`)
    if (what === 'TOOLS') item = js('text(ALL_TOOLS.map(t => t.name).join(" "))')
    else if (what === 'ASKPERM') item = nested('exec_command', { cmd: 'touch /tmp/perm-marker', sandbox_permissions: 'require_escalated', justification: 'Make a marker outside?' })
    else if (CMD[what]) item = nested('exec_command', { cmd: CMD[what][0], yield_time_ms: CMD[what][1] ? 1000 : 280000 })
    else if (what === 'LOOPTOOLS' || what === 'AFTER_TOOL' && decide(inp.filter(i => i.role === 'user').map(i => textOf(i.content)).join('\n')) === 'LOOPTOOLS') item = nested('exec_command', { cmd: 'echo loop ' + id, yield_time_ms: 5000 })
    else if (what === 'RUNSLEEP') item = nested('exec_command', { cmd: 'sleep 299', yield_time_ms: 280000 })
    else if (what === 'ASKQ') {
      const args = { questions: [{ id: 'colour', header: 'Colour', question: 'Which colour?', options: [{ label: 'Red', description: 'A red one' }, { label: 'Blue', description: 'A blue one' }] }] }
      const top = [...(body.tools ?? []), ...inp.filter(i => i.type === 'additional_tools').flatMap(i => i.tools ?? [])]
      const own = top.flatMap(t => [t.name, ...(t.tools ?? []).map(u => u.name)]).includes('request_user_input')
      item = own ? { type: 'function_call', id: 'fc_' + id, call_id: 'call_' + id + '_' + Date.now(), name: 'request_user_input', arguments: JSON.stringify(args) } : nested('message_user__request_user_input', args)
    }
    else if (what === 'STREAMTEXT') item = await msg(Array.from({ length: 400 }, (_, i) => `word${i} ` + (i % 12 === 11 ? '\n\n' : '')), 250)
    else if (what === 'SLOWTURN') { item = await msg(['Slow answer ' + id]) }
    else item = await msg([(what === 'GOON' ? 'Went on, reply number ' : 'Reply number ') + id + '.'])
    if (!item || closed.v) return
    send('response.output_item.done', { output_index: 0, item })
    send('response.completed', { response: { ...response, status: 'completed', output: [item], usage: USAGE } })
    res.end()
  })
}).listen(PORT, '127.0.0.1', () => log({ up: true }))
