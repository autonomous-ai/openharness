export function formatDistance(metres, system = 'metric') {
  if (system === 'imperial') return `${(metres / 1609.344).toFixed(1)} mi`
  return metres < 1000 ? `${Math.round(metres)} m` : `${(metres / 1000).toFixed(1)} km`
}

export function formatHeight(metres, system = 'metric') {
  if (system !== 'imperial') return `${Math.round(metres)} m`
  const feet = metres / 0.3048
  return `${(feet > 1000 ? Math.round(feet / 10) * 10 : Math.round(feet)).toLocaleString('en')} ft`
}
