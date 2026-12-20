/** Every cue moved by some milliseconds, later or, when negative, earlier. */
export function shift(cues, by) {
  const move = (time) => Math.max(0, time + by)
  return cues.map((cue) => ({ ...cue, start: move(cue.start), end: move(cue.end) }))
}
