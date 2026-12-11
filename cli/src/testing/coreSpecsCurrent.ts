/**
 * The core's gate's global setup: it fails the run before any spec while src/architecture.coreSpecs.txt is out of
 * date. The gate runs the specs that list names, so a stale list ran the wrong set and passed, to fail later in PR CI's
 * coreSpecs.spec.ts (#5200).
 */
import { fileURLToPath } from 'node:url'
import { assertCoreSpecsCurrent } from './coreSpecs.js'

export function setup(): void {
  assertCoreSpecsCurrent(fileURLToPath(new URL('..', import.meta.url)))
}
