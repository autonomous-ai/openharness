// What we pass to pollenmark.init. The project's stored settings (retention) are in pollenmark.json.
export const analyticsConfig = {
  project: 'loamhatch-web',
  ingest: 'https://eu.ingest.pollenmark.io',
  maskIp: false,
  autocapture: { pageviews: true, clicks: true },
  replay: { enabled: true, sampleRate: 0.2 },
}
