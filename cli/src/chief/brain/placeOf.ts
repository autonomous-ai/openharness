/** Where in Chief's own code [error] was thrown, for the steps Chief writes down: the file and the line, and no word of the message, which may hold somebody's words. '' where that is not known. */
export const placeOf = (error: unknown): string => {
  if (!(error instanceof Error) || !error.stack) return ''
  const at = error.stack.indexOf(error.message), frames = at < 0 ? '' : error.stack.slice(at + error.message.length)
  return /^\s+at .*?([\w.-]{1,60}\.[cm]?[jt]s):(\d+):\d+\)?$/mu.exec(frames)?.slice(1, 3).join(':') ?? ''
}
