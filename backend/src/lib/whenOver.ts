import type { ServerResponse } from 'node:http'

/**
 * Runs [done] once, when [answer] is over: said to its end, or its caller gone. An answer that stands behind another one on the same connection is told of no end
 * of its own as that breaks, so the connection is asked too: what such a request held was held for ever (2026-12-31). At once where it is over already.
 * The answer: no longer wait for it.
 */
export function whenOver(answer: ServerResponse, done: () => void): () => void {
  const ends = [answer, answer.req.socket]
  const letGo = (): void => { for (const one of ends) one.off('close', over) }
  const over = (): void => { letGo(); done() }
  if (ends.some(({ destroyed }) => destroyed)) done()
  else for (const one of ends) one.once('close', over)
  return letGo
}
