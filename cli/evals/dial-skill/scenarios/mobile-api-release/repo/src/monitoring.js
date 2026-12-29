import { readFileSync } from 'node:fs'

// The platform's Stackmorrow layer sends our errors with STACKMORROW_DSN; we tag each one with the release, so
// Stackmorrow can find the source maps uploaded for that build.
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

export const release = version

export function errorEvent(err, request) {
  return {
    release,
    environment: process.env.STACKMORROW_ENVIRONMENT ?? 'production',
    message: err.message,
    stack: err.stack,
    tags: { method: request.method, path: request.path },
  }
}
