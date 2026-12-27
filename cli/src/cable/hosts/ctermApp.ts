/**
 * CTerm (#6259): an agent in a CTerm terminal, by the session its hook sent. macOS only, where CTerm runs.
 *
 * A tap and a rest open `cterm://session/<uuid>` (appLink.ts), which shows that terminal's tab (CTerm 1.4.6 or later) and
 * goes to CTerm alone by its bundle id. An older CTerm sends no session: its agents have no pane, and a tap only brings
 * CTerm forward (open.ts).
 */
import type { HostAdapter, Pane, Place } from './adapter.js'
import { createAppLink, type AppLinkDeps } from './appLink.js'
import { APP_BUNDLES, CTERM_ID, inCterm } from './hostDetect.js'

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
      session: CTERM_ID,
      url: (session) => `cterm://session/${session}`,
      bundle: APP_BUNDLES.cterm,
    }),
  }
}
