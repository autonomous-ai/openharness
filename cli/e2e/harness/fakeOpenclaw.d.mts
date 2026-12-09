/** What `fakeOpenclawScript` writes into the fake and `run` reads back (fakeOpenclaw.mjs, its header names each). */
export interface FakeOpenclawOptions {
  steps: string
  events: string
  oldNode?: boolean
  noToken?: boolean
  startup?: 'auto' | 'manual'
  history?: 'ok' | 'fail' | 'fail-always'
  respawn?: boolean
}

/** fakeOpenclaw.mjs: the text of the `openclaw` the test writes at `OPENCLAW_PATH`. */
export function fakeOpenclawScript(options: FakeOpenclawOptions): string

/** fakeOpenclaw.mjs: the fake itself, in the `openclaw` process. */
export function run(options: FakeOpenclawOptions): void
