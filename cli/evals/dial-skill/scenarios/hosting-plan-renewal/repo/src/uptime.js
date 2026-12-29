export const INTERVAL_SECONDS = 300

/** The uptime monitor's checks: every site in config/sites.json but one marked `"monitor": false`. */
export function checksFor(sites) {
  return {
    interval_seconds: INTERVAL_SECONDS,
    checks: sites.filter((site) => site.monitor).map((site) => ({ name: site.site, url: new URL(site.path ?? '/', 'https://' + site.host).href })),
  }
}
