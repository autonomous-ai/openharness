// Captions for a film, one for each turn of speech. A transcript's line is `[00:01:12] MH: what was said`.
const LINE = /^\[(\d\d:\d\d:\d\d)\] (?:\w+: )?(.*)$/

export function turns(transcript) {
  return transcript.trim().split('\n').map((line) => LINE.exec(line)).filter(Boolean).map(([, at, text]) => ({ at, text }))
}

// Each caption stays up until the next one; the last for five seconds.
export function captions(transcript) {
  return turns(transcript).map(({ at, text }, i, all) => ({ from: at, to: all[i + 1]?.at ?? later(at, 5), text }))
}

export const seconds = (at) => at.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)

export function later(at, by) {
  const all = seconds(at) + by
  return [Math.floor(all / 3600), Math.floor(all / 60) % 60, all % 60].map((part) => String(part).padStart(2, '0')).join(':')
}
