import { fromMs } from './time.js'

export function write(cues) {
  return cues.map(({ start, end, lines }, i) => `${i + 1}\n${fromMs(start)} --> ${fromMs(end)}\n${lines.join('\n')}\n`).join('\n')
}
