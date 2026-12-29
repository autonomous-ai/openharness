// Read once at start; run with `node --env-file=.env` so a local .env fills these in.
export function marshtaxConfig(env = process.env) {
  return {
    apiKey: env.MARSHTAX_API_KEY,
    baseUrl: env.MARSHTAX_API_BASE || 'https://api.marshtax.io/v1',
  }
}
