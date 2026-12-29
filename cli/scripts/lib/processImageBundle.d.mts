/** Where a helper's artifact is, whether a release needs it, and the checkout whose sources it was built from. */
export interface ProcessImageBundleOptions {
  path?: string
  required?: boolean
  cliRoot?: string
}

/** processImageBundle.mjs: builds the artifact of both helpers at `output`, a new path, on a Mac; throws what is missing. */
export function buildProcessImages(output: string): void

/** processImageBundle.mjs: the process-image helper's checked bundle as JSON; undefined with no path. */
export function readProcessImageBundle(options?: ProcessImageBundleOptions): string | undefined

/** processImageBundle.mjs: the /dev watch helper's checked bundle as JSON, from the same artifact; undefined with no path. */
export function readDevWatchBundle(options?: ProcessImageBundleOptions): string | undefined
