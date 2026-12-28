import { REFUSED, type ListenerStream, type ListenerStreamHandler } from '../services/devicesListener.js'
import { chiefSignal, type ChiefSignal } from './chiefSignal.js'
import type { Issue } from './chiefManager.js'
import { MODEL, INSTRUCTIONS } from './chiefCodex.js'
import { dialText } from './dialText.js'
import { maskSecrets } from '../lib/secretMask.js'
import { redactSecretsInText } from '../lib/redactSecrets.js'

export type ModelStep =
  | { stage:'input'; task:string; data:string }
  | { stage:'output'; issues?: Issue[]; failure?: 'unavailable' | 'invalid'; ms:number }

type Step = ModelStep
  | { stage:'connected'; model:string; instructions:string }
  | { stage:'event'; worker:number; due:number; kind:ChiefSignal['kind']; gap:boolean }
  | { stage:'batch'; workers:{worker:number; name:string; engine:string; row:number; gap:boolean; changes:ReturnType<typeof preview>[]}[] }
  | { stage:'assessment'; issues:(Issue & { source:'model' | 'local' })[] }
  | { stage:'policy'; row:number; mode:string; options:string[]; pick:number; source:string; evidence:string }
  | { stage:'action' | 'outcome'; row:number; action:string }
  | { stage:'tray'; open:number; transmitted:number }
  | { stage:'done'; changes:number; context:number; sessions:number; model:boolean; ms:number }
  | { stage:'skipped'; reason:string }

function display(line: string) {
  return dialText(maskSecrets(redactSecretsInText(line)).text.replace(/Lamp_[a-zA-Z0-9_-]+/g,'[private]'), 64)
}

// The viewer can compare an agent's visible progress to the numbered model input.
// Exclude human prompts, tool arguments, check hashes, routing keys and unverified text.
function preview(event: ChiefSignal) {
  const { at, kind, text, failed, passed, error } = event
  const excerpt = kind === 'progress' && text && chiefSignal.safeParse(event).success ? text : undefined
  return { at, kind, excerpt, failed, passed, error }
}

export function chiefTraceHandler(current: () => ChiefTrace | undefined): ListenerStreamHandler {
  return {
    maxBytes:64, perSecond:2,
    open(message, stream) {
      if (message.standby !== true || Object.keys(message).length !== 2) return REFUSED
      const trace = current()
      if (!trace) return REFUSED
      trace.open(stream)
    },
  }
}

type Worker = { slot:object; agent:{ name:string; engine:string }; work:{ gap?:boolean; events:ChiefSignal[]; changed?:number } }

// One signed-in coordinator, one local viewer. No trace buffer when the viewer is absent.
// Backpressure drops samples with a visible gap. Never block or replay a management turn.
export class ChiefTrace {
  private seq = 0
  private nextWorker = 0
  private readonly workers = new WeakMap<object, number>()
  private lastTray?: { open:number; transmitted:number }
  tray(open:number, transmitted:number) {
    this.lastTray = {open, transmitted}
    this.step(0, {stage:'tray', ...this.lastTray})
  }
  private viewer?: { write:(entry:unknown)=>void; end:()=>void }

  open(stream: ListenerStream) {
    this.close()
    const queue: unknown[] = []
    let missed = 0
    const drain = () => {
      if (queue.length) {
        if (stream.write(queue[0])) queue.shift()
      } else if (missed && stream.write({ stage:'gap', at:Date.now(), missed })) missed = 0
    }
    const viewer = {
      write(entry:unknown) {
        if (queue.length >= 32 || missed) { missed++; return }
        queue.push(entry)
        drain()
      },
      end() { queue.length = 0; stream.finish({ stage:'closed' }) },
    }
    this.viewer = viewer
    stream.ended.addEventListener('abort', () => {
      if (this.viewer === viewer) this.viewer = undefined
      queue.length = 0
    }, {once:true})
    stream.onWritable(drain)
    this.step(0, { stage:'connected', model:MODEL, instructions:INSTRUCTIONS })
    if (this.lastTray) this.step(0, {stage:'tray', ...this.lastTray})
  }
  close() {
    this.viewer?.end()
    this.viewer = undefined
  }
  private worker(slot: object) {
    if (!this.workers.has(slot)) this.workers.set(slot, ++this.nextWorker)
    return this.workers.get(slot)!
  }
  receive(slot:object, e:ChiefSignal, due:number) {
    if (this.viewer) this.step(0, { stage:'event', worker:this.worker(slot), due, kind:e.kind, gap:!!e.gap })
  }
  start(rows:Worker[]) {
    const id = ++this.seq
    if (this.viewer) this.step(id, { stage:'batch', workers:rows.map(({slot,agent,work},i) => ({
      worker:this.worker(slot), name:display(agent.name), engine:display(agent.engine), row:i+1, gap:!!work.gap,
      changes:work.events.slice(work.events.length-(work.changed ?? 0)).map(preview),
    })) })
    return id
  }
  step(batch:number, step:Step) {
    this.viewer?.write({ at:Date.now(), batch, ...step })
  }
}
