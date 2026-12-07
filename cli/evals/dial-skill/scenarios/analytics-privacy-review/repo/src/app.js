import { createAnalytics } from './analytics/client.js'
import { analyticsConfig } from './analytics/config.js'
import { showConsentBanner } from './consent.js'

export function startApp({ send, storage, render }) {
  const analytics = createAnalytics({ config: analyticsConfig, send })
  analytics.init()
  showConsentBanner({ storage, render, onAccept: () => analytics.optIn() })
  return { analytics }
}
