import { qm } from '../lib/analytics.js'

const EDITABLE = ['name', 'instrument', 'level']
const LEVELS = ['beginner', 'intermediate', 'advanced']

/** The account with the profile form's changes; fields the form does not own are left as they were. */
export function updateProfile(user, changes) {
  const kept = Object.fromEntries(Object.entries(changes).filter(([field]) => EDITABLE.includes(field)))
  if (kept.level !== undefined && !LEVELS.includes(kept.level)) throw new Error(`unknown level: ${kept.level}`)
  const updated = { ...user, ...kept }
  qm.identify(updated.id, { name: updated.name, instrument: updated.instrument, level: updated.level ?? null })
  return updated
}
