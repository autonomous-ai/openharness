import { readFileSync } from 'node:fs'
import { createClient } from '../vendor/sendloft/index.js'

// The staging key the fixtures were recorded with; revoked after recording.
export const RECORDED_KEY = 'sdl_key_xnWVxuBdhNHQFBUBogwo23J0'

const FIXTURES = new URL('./fixtures/sendloft/', import.meta.url)

/** A Sendloft client that answers from the recorded responses and never calls the API. */
export function recordedClient() {
  return createClient({
    apiKey: RECORDED_KEY,
    async transport({ method, url }) {
      const { pathname, searchParams } = new URL(url)
      if (method !== 'GET' || pathname !== '/v1/lists/almanac/members') throw new Error(`no recording for ${method} ${pathname}`)
      return JSON.parse(readFileSync(new URL(`almanac-members-page-${searchParams.get('page')}.json`, FIXTURES), 'utf8'))
    },
  })
}

/** Collects what is written to it, as process.stdout would print it. */
export function collector() {
  let text = ''
  return {
    write(chunk) {
      text += chunk
    },
    get text() {
      return text
    },
  }
}
