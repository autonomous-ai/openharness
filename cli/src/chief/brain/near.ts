/**
 * Which of what waits a sentence of Chief's comes near. The model never puts a decision in its own words: "Can you add it
 * tonight?" told nothing of what for, and the "yes" to it had nothing to be a yes to (a walk, 2026-12-29). Code puts that one
 * whole, and it is before them from then on.
 */
import type { Decision } from '../types.js'
import { content } from './heard.js'

/** Those of [open] that [text] names by their topic, or that it says [least] words of, in the order they come in it. */
export function nearTo(open: Decision[], text: string, least: number): Decision[] {
  const said = content(text), at = (word: string): number => said.indexOf(word)
  return open.flatMap((d) => {
    const topic = [...new Set(content(d.topic ?? ''))], asks = [...new Set(content(`${d.question} ${d.options.join(' ')}`))].filter((word) => at(word) >= 0)
    const isNamed = topic.length > 0 && topic.every((word) => at(word) >= 0)
    return isNamed || asks.length >= least ? [{ d, first: Math.min(...[...(isNamed ? topic : []), ...asks].map(at)), hits: asks.length + (isNamed ? topic.length : 0) }] : []
  }).sort((a, b) => a.first - b.first || b.hits - a.hits).map(({ d }) => d)
}
