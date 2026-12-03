// Read once at start; the web app runs with `node --env-file=.env` so a local .env fills these in.
export function shopConfig(env = process.env) {
  return {
    catalogBase: env.CATALOG_API_BASE || 'https://catalog.mirefallow.com/v1',
  }
}
