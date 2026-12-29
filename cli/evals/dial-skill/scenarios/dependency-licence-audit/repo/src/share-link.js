import { parse, stringify } from '../vendor/qsbramble/index.js'

const BASE = 'https://tussockmere.io/route'

export function shareLink({ trailId, days = 1, huts = [] }) {
  return `${BASE}?${stringify({ trail: trailId, days, huts })}`
}

export function readShareLink(link) {
  const { trail, days = '1', huts = [] } = parse(new URL(link).search)
  return { trailId: trail, days: Number(days), huts }
}
