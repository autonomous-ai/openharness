import { toMs } from './time.js'

/** The cues of a SubRip file: a number, its times, its lines of text, then a blank line. */
export function parse(text) {
  const cues = []
  let cue = null
  let numbered = false
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') {
      if (cue) cues.push(cue)
      cue = null
      numbered = false
    } else if (cue) {
      cue.lines.push(line)
    } else if (numbered) {
      const [start, end] = line.split(' --> ').map(toMs)
      cue = { start, end, lines: [] }
    } else {
      numbered = true
    }
  }
  return cues
}
