import { hostDisplayName } from './hosts/hostDetect.js'
import { HELD_LINES } from './paneDelivery.js'

/** A toast's `{name}`: the agent's name, cut to this many characters and "…", so every line fits the Pro's notice (#5364):
 *  the largest cut at which every line, with this many of the Pro's widest glyph ("@") and the "..." it draws for "…",
 *  fits its 600 px (the widest, "Not sent: {name} did not answer.", is 582 px; the Max's pill holds 31). The Pro's and the
 *  Max's width tests hold it to that, each with its own font's widest glyph. */
export const TOAST_NAME_MAX = 11

/** Every toast a device is sent, by kind: the one place a toast's words are written, for the dial, the Pro and the Max
 *  alike (#5364). `{app}` is filled only from hostDisplayName's fixed table, `{name}` only with the agent's name cut to
 *  TOAST_NAME_MAX: no other program's words have a way in. The Pro's width test measures each at its worst
 *  (devices/harness-pro/firmware/test/toast_lines.txt, which toastLine.spec.ts keeps in step). */
export const TOAST_LINES = {
  answer_here: 'Answer it on your computer.',
  model_in_app: 'Change its model in {app}.',
  stop_in_app: 'Stop it in {app}.',
  answer_in_app: 'Answer it in {app}.',
  // A tapped card of a caller no list holds (#6459): which app it runs in is not known.
  open_in_its_app: 'Open it in its app.',
  not_opened: '{app} did not open it.',
  fork_after_turn: "Fork after {name}'s turn.",
  fork_gone: 'That agent is gone.',
  fork_failed: 'Could not fork. Try again.',
  fork_never: "This agent can't be forked.",
  queued: 'Queued for {name}.',
  replaced: 'Replaced by your newer words.',
  gone: 'Not sent: {name} is gone.',
  sent: 'Sent to {name}.',
  stayed_busy: 'Not sent: {name} stayed busy.',
  no_answer: 'Not sent: {name} did not answer.',
  not_stopped: "{name} didn't stop.",
  refused: 'Not sent: {app} refused it.',
  // A pane's app with a setting only the person can change (#5345): its host names the kind (PaneLineKind).
  rex_remote_control: 'Rex: turn on Remote Control',
  // Another computer's card on a dial host (#5597): its agent is that computer's, which nothing here opens. {name} is that
  // computer's name on this one's list.
  on_machine: 'On {name}',
  // A change of model or effort that was refused (#6412): its agent is at work, or holds words not sent yet; or any other.
  model_busy: 'Not changed: {name} is busy.',
  model_failed: 'Could not change it.',
  // The device restarted while it recorded (#6430).
  voice_lost: 'Voice not sent. Say it again.',
  // Typed, their Enter withheld (#6372): the words of a card's answer that ends the same.
  withheld: HELD_LINES.withheld,
} as const

export type ToastKind = keyof typeof TOAST_LINES

/** A line's parameters, read from its words: `app` is an app's id (hostDisplayName's key), never a name; `name` is the
 *  agent's name as it is listed. */
type Params<Words extends string> = (Words extends `${string}{app}${string}` ? { app: string } : unknown)
  & (Words extends `${string}{name}${string}` ? { name: string } : unknown)

/** A toast: its kind and the parameters its words name, never text. */
export type ToastLine = { [K in ToastKind]: { kind: K } & Params<(typeof TOAST_LINES)[K]> }[ToastKind]

/** The words a device shows for [line]. Filled by a function, so a name's own `$&` is never a replacement pattern. */
export function toastText(line: ToastLine): string {
  const words: string = TOAST_LINES[line.kind]
  return words
    .replace('{app}', () => ('app' in line ? hostDisplayName(line.app) : ''))
    .replace('{name}', () => ('name' in line ? cutName(line.name) : ''))
}

/** Cut by code point, so an emoji at the cut is kept whole or dropped whole, never half a surrogate pair. */
function cutName(name: string): string {
  const points = Array.from(name)
  return points.length > TOAST_NAME_MAX ? `${points.slice(0, TOAST_NAME_MAX).join('')}…` : name
}
