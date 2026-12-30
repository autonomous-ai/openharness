/** A hook of Harness's in and out of a person's settings: over documents of any shape and layout, every other byte stays. */
import { expect, it } from 'vitest'
import { withHook, withoutHooks } from './settingsHookText.js'

const EVENTS = ['SessionStart', 'Stop']
const ours = (port = 18473) => ({ type: 'command', command: `/n/node /h/notify.mjs --port ${port} --data-dir /d --engine muse`, timeout: 5, async: true })

/** A document of one [seed]: any nesting, any blanks, strings that look like brackets, hooks of the person's. */
function document(seed: number): string {
  const next = (n: number): number => { seed = (seed * 48271) % 2147483647; return seed % n }
  const blank = () => ['', '', ' ', '\n', '\r\n\t', '  '][next(6)]
  const word = () => ['"a"', '"}]"', '"\\\\"', '"\\"{,"', '"é\\u007d"', '1', '-2.50e+3', 'true', 'null', '[]', '{}'][next(11)]
  const list = (items: string[], [open, close]: string) => `${open}${items.map((item) => blank() + item + blank()).join(',')}${blank()}${close}`
  const value = (depth: number): string => depth === 0 || next(3) === 0 ? word()
    : next(2) ? list(Array.from({ length: next(4) }, () => value(depth - 1)), '[]')
      : list(Array.from({ length: next(4) }, (_, at) => `"k${at}"${blank()}:${blank()}${value(depth - 1)}`), '{}')
  const block = () => list([`"matcher":${blank()}"x,]"`, `"hooks"${blank()}:${list(Array.from({ length: 1 + next(2) }, () => '{"type":"command", "command":"/their/own"}'), '[]')}`], '{}')
  const events = ['Stop', 'PreToolUse', 'SessionStart'].slice(0, 1 + next(3)).map((event) => `"${event}"${blank()}:${blank()}${list(Array.from({ length: 1 + next(2) }, block), '[]')}`)
  const members = [`"schema_version"${blank()}:${blank()}1`, `"a"${blank()}:${value(3)}`, ...(next(2) ? [`"hooks"${blank()}:${blank()}${list(events, '{}')}`] : []), `"b":${value(2)}`]
  return blank() + list(next(2) ? members : members.reverse(), '{}') + blank()
}

it('gives any document back as it was, and reads as that document with one hook more an event', () => {
  for (let seed = 1; seed <= 2000; seed++) {
    const theirs = document(seed), before = JSON.parse(theirs)
    const text = withHook(theirs, EVENTS, ours()), after = JSON.parse(text)
    for (const event of EVENTS) expect(after.hooks[event].pop(), theirs).toEqual({ hooks: [ours()] })
    for (const event of EVENTS) if (!after.hooks[event].length) delete after.hooks[event]
    if (!Object.keys(after.hooks).length) delete after.hooks
    expect(after, theirs).toEqual(before)
    expect(withHook(text, EVENTS, ours())).toBe(text)
    const moved = withHook(text, EVENTS, ours(19999))
    expect(moved).toBe(text.replaceAll('18473', '19999'))
    expect(withoutHooks(moved)).toEqual({ text: theirs, removed: 2 })
    expect(withoutHooks(theirs)).toEqual({ text: theirs, removed: 0 })
  }
})
