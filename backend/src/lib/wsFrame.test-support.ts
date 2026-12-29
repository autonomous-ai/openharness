import { metrics } from './metrics.js'
import type { FrameSocket } from './wsFrame.js'

/** The text frames this process has dropped on [socket] so far, as its metrics count them. */
export async function droppedFrames(socket: FrameSocket): Promise<number> {
  const counter = metrics.registry.getSingleMetric('ws_frames_dropped_total')
  if (!counter) return 0
  return (await counter.get()).values.find(v => v.labels.socket === socket)?.value ?? 0
}
