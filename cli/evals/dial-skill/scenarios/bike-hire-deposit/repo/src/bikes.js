// A Cogsallow bike as we keep it (docs/cogsallow-api.md).
export function fromCogsallow(raw) {
  if (raw?.object !== 'bike') throw new Error('not a Cogsallow bike')
  return { id: raw.id, name: raw.name, type: raw.type, available: raw.status === 'available' }
}
