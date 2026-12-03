import { qm } from '../lib/analytics.js'

const LISTS = ['new-arrivals', 'teacher-picks', 'sales']

/** Joins an account to the lists it ticked, each once. */
export function subscribe(userId, lists) {
  const joined = [...new Set(lists)]
  const unknown = joined.filter((list) => !LISTS.includes(list))
  if (unknown.length > 0) throw new Error(`unknown list: ${unknown.join(', ')}`)
  if (joined.length === 0) throw new Error('no list ticked')
  qm.track('Newsletter Joined', { userId, lists: joined })
  return { userId, lists: joined }
}
