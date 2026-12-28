/**
 * CTerm (#6259): an agent in a CTerm terminal, by the session its hook sent. macOS only, where CTerm runs.
 *
 * A tap and a rest open `cterm://session/<uuid>` (appLink.ts), which shows that terminal's tab (CTerm 1.4.6 or later) and
 * goes to CTerm alone by its bundle id. An older CTerm sends no session: its agents have no pane, and a tap only brings
 * CTerm forward (open.ts).
 *
 * A sleeping agent (ctermSleeping.ts) has no terminal's session: `cterm://conversation/<uuid>` shows its tab by its
 * conversation and leaves it asleep (#6331).
 */
import type { HostAdapter, Pane, Place } from './adapter.js'
import { createAppLink, type AppLinkDeps } from './appLink.js'
import { APP_BUNDLES, CMUX_UUID, inCterm } from './hostDetect.js'

const CONVERSATION = 'conversation/'
/** A terminal's session, or a conversation: a whole UUID, and nothing beside it but that one word before it. */
const LINKED = new RegExp(`^(${CONVERSATION})?${CMUX_UUID}$`)

/** The pane of a sleeping agent, by its Claude Code session. */
export const ctermConversation = (session: string): Pane => ({ adapter: 'cterm', id: `${CONVERSATION}${session}` })

export function createCtermAppAdapter(deps: AppLinkDeps): HostAdapter & Required<Pick<HostAdapter, 'canShow' | 'show'>> {
  return {
    id: 'cterm',
    tap: 'instead',
    bundle: APP_BUNDLES.cterm,
    paneOf(place: Place): Pane | undefined {
      if (deps.platform !== 'darwin' || place.host !== 'cterm' || !inCterm(place.hints)) return undefined
      return { adapter: 'cterm', id: place.hints.CTERM_SESSION }
    },
    ...createAppLink(deps, {
      session: LINKED,
      url: (id) => `cterm://${id.startsWith(CONVERSATION) ? id : `session/${id}`}`,
      bundle: APP_BUNDLES.cterm,
    }),
  }
}
