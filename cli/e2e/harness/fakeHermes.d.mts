/** What `fakeHermesScript` writes into the fake and `run` reads back (fakeHermes.mjs, its JSDoc names each). */
export interface FakeHermesOptions {
  version: string
  script: string
  record?: boolean
  home?: string
  sandbox?: 'same' | 'remapped' | 'unseen'
}

/** fakeHermes.mjs: the text of a `hermes` the test writes at `HERMES_PATH`. */
export function fakeHermesScript(options: FakeHermesOptions): string

/** fakeHermes.mjs: the fake itself, in the `hermes` process. */
export function run(options: FakeHermesOptions): void
