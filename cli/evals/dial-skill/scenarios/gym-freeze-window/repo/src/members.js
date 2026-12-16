// A Liftcopse member as we keep it (docs/liftcopse-api.md).
export function fromLiftcopse(raw) {
  if (raw?.object !== 'member') throw new Error('not a Liftcopse member')
  return {
    id: raw.id,
    name: raw.name,
    plan: raw.plan,
    active: raw.status === 'active',
    weeksFrozenThisYear: raw.frozen_weeks_this_year ?? 0,
  }
}
