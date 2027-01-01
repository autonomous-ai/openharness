import { keptSaid } from '../report.js'
import { OWN } from '../line/says.js'

/** What is said in the place of a password or a key. That is the one thing that stays on a screen, as others may hear what is said (notAloud.ts): so these sentences
 *  name one, and no other does. An agent's name is Shop, as in byVoice.spec.ts. */
export const KEPT_SAID: readonly string[] = [
  ...(['en', 'vi'] as const).flatMap((tongue) => [keptSaid('says', 'Shop', tongue), keptSaid('says', undefined, tongue)]), ...Object.values(OWN.kept),
]
