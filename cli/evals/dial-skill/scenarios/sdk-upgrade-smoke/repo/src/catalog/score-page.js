import { qm } from '../lib/analytics.js'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

/** What a score's page shows; prices are kept in cents. */
export function viewScore(score, userId) {
  qm.page('Score', { userId, scoreId: score.id, composer: score.composer })
  return {
    heading: `${score.title} (${score.composer})`,
    price: usd.format(score.priceCents / 100),
    pages: `${score.pages} ${score.pages === 1 ? 'page' : 'pages'}`,
  }
}
