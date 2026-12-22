/**
 * Each service's own link to the core in this process, by its name, while the core holds it (services/process.ts
 * `runServiceProcess`): what its counts go over (processCoreApi.ts `count`), so no service has to wire them, and a
 * copy of its API counts too. A module of its own: the link loads nothing of the API built on it, and a test that
 * stands in for the link keeps this map.
 */
import type { CoreConnection } from './process.js'

export const coreLinks = new Map<string, Pick<CoreConnection, 'query'>>()
