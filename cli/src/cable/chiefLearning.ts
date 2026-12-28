import { errorKind } from '../lib/log.js'
import { programPath } from '../lib/binaryOnPath.js'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { Comparison } from './chiefPolicy.js'

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
type Job = { owner: string } & (
  { op: 'forget' } | { op: 'train'; version: string; examples: Comparison[] } |
  { op: 'score'; version: string; rows: { prompt: string; actions: string[] }[] }
)
type Result = { ok: boolean; promoted?: boolean; scores?: number[][] }
type Run = (request: Job) => Promise<Result>

// The operator provisions a restricted SSH alias. Neither the model nor a client
// supplies commands, arguments, a host, or a filesystem path. Reuse the warm worker.
export function rewardWorker() {
  let child: ChildProcessWithoutNullStreams | undefined
  let idle: NodeJS.Timeout | undefined
  let pending: ((err?: Error, reply?: Result) => void) | undefined
  function close() {
    clearTimeout(idle)
    const old = child
    child = undefined
    old?.stdin.end()
    old?.kill()
    pending?.(new Error('Chief worker offline'))
  }
  function connect() {
    const ssh = programPath('ssh')
    if (!ssh) throw Error('Chief needs SSH')
    const proc = spawn(ssh, [
      '-T', '-oBatchMode=yes', '-oForwardAgent=no', '-oStrictHostKeyChecking=yes', '-oConnectTimeout=6',
      'harness-chief-gpu', 'harness-chief-policy',
    ], { windowsHide: true, stdio: 'pipe' })
    child = proc
    const failed = () => { if (child === proc) close() }
    proc.once('error', failed).once('close', failed)
    proc.stdin.on('error', failed)
    proc.stderr.resume()
    let input = ''
    proc.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (proc !== child) return
      input += chunk
      if (!pending || input.length > 16384) return failed()
      if (!input.includes('\n')) return
      try {
        const result = JSON.parse(input)
        input = ''
        if (typeof result?.ok !== 'boolean') return failed()
        pending(undefined, result)
      } catch { failed() }
    })
    return proc
  }
  const run: Run = job => new Promise((resolve, reject) => {
    if (pending) return reject(new Error('Chief worker busy'))
    clearTimeout(idle)
    const proc = child ?? connect()
    const deadline = setTimeout(close, job.op === 'train' ? 300000 : 20000)
    pending = (error, reply) => {
      clearTimeout(deadline)
      pending = undefined
      if (error || !reply) return reject(error)
      idle = setTimeout(close, 300000)
      idle.unref()
      resolve(reply)
    }
    proc.stdin.write(JSON.stringify(job) + '\n')
  })
  return { run, close }
}

export type TrainingState = { active?: string; attempted?: string; erase?: boolean }
export class ChiefLearning {
  private readonly owner: string
  private timer?: NodeJS.Timeout
  private examples: Comparison[] = []
  private state: TrainingState = {}
  private persist?: (value: TrainingState) => void
  private job?: Promise<void>
  private closed = false
  private scoring = false
  private trainAfterScore = false
  constructor(owner: string, private readonly run: Run, private readonly log: (message: string) => void,
    private readonly stop?: () => void) {
    this.owner = digest(owner)
  }
  restore(state: TrainingState, persist: (value: TrainingState) => void) {
    this.state = state
    this.persist = persist
  }
  changed(examples: Comparison[], erase = false) {
    // The trainer must see both directions of the same comparison. A late
    // alert means the owner would have wanted it now instead of waiting.
    this.examples = examples.map(pair => pair.chosen === 'Notify earlier' && pair.rejected === 'Notify now'
      ? { prompt: pair.prompt, chosen: 'Notify now', rejected: 'Wait' } : pair)
    if (erase || this.state.erase) {
      this.state = { erase: true }
      void this.purge()
    }
    this.schedule()
  }
  private schedule() {
    clearTimeout(this.timer)
    if (this.closed || (!this.state.erase && this.examples.length < 12)) return
    const now = Date.now()
    const time = new Date(now)
    // Choose the day first. A skipped 02:00 can otherwise carry 03:00 into tomorrow.
    if (time.getHours() >= 2) time.setDate(time.getDate() + 1)
    time.setHours(2, 0, 0, 0)
    this.timer = setTimeout(() => void this.train().finally(() => this.schedule()), +time - now)
    this.timer.unref()
  }
  private async purge() {
    if (this.job || this.scoring || this.closed) return
    this.job = this.run({ op: 'forget', owner: this.owner }).then(result => {
      if (!result.ok) throw Error('erase')
      this.persist?.({})
      this.state = {}
    }).catch((error) => this.log('chief model removal pending' + ' · ' + errorKind(error))).finally(() => { this.job = undefined })
    await this.job
  }
  async train() {
    if (this.closed || this.job) return
    // A score can hold the worker at 02:00. Resume once it finishes, even on failure.
    if (this.scoring) {
      this.trainAfterScore = true
      return
    }
    if (this.state.erase) await this.purge()
    if (this.state.erase || this.examples.length < 12 || this.closed) return
    const version = digest(JSON.stringify(this.examples))
    if (this.state.attempted === version) return
    this.job = this.run({ op: 'train', owner: this.owner, version, examples: this.examples }).then(result => {
      if (!result.ok) throw Error('training')
      if (this.state.erase || this.closed) return
      const next = { attempted: version, active: result.promoted ? version : this.state.active }
      this.persist?.(next)
      this.state = next
      this.log(result.promoted ? 'chief model promoted' : 'chief model unchanged')
    }).catch((error) => this.log('chief training unavailable' + ' · ' + errorKind(error))).finally(() => {
      this.job = undefined
      if (this.state.erase) void this.purge()
    })
    await this.job
  }
  async rank(prompts: string[]) {
    const version = this.state.active
    if (!version || this.closed || this.scoring || this.job || !prompts.length || prompts.length > 16) return
    this.scoring = true
    try {
      const rows = prompts.map(prompt => ({ prompt, actions: ['Notify now', 'Wait'] }))
      const { ok, scores } = await this.run({ op: 'score', owner: this.owner, version, rows })
      if (!ok || version !== this.state.active || this.closed || !Array.isArray(scores) ||
        scores.length !== rows.length || scores.some(r => !Array.isArray(r) || r.length !== 2 || !r.every(Number.isFinite))) return
      const margin = scores.map(([now, wait]) => now - wait)
      return margin.indexOf(Math.max(...margin)) + 1
    } catch (error) {
      this.log('chief model unavailable' + ' · ' + errorKind(error))
    } finally {
      this.scoring = false
      if (this.state.erase) void this.purge()
      else if (this.trainAfterScore) void this.train()
      this.trainAfterScore = false
    }
  }
  close() {
    this.closed = true
    clearTimeout(this.timer)
    this.stop?.()
  }
}
