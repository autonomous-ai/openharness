// cli's own test settings, for one file that lies outside of cli and finds its packages there.
import { fileURLToPath } from 'node:url'
import base from '../../../../cli/vitest.config.ts'

const here = fileURLToPath(new URL('.', import.meta.url)), cli = fileURLToPath(new URL('../../../../cli/', import.meta.url))
export default {
  root: cli,
  resolve: { alias: { ws: `${cli}node_modules/ws/wrapper.mjs`, vitest: `${cli}node_modules/vitest` } },
  test: { ...base.test, include: [`${here}real_cable.spec.ts`, `${here}real_lines.spec.ts`], testTimeout: 1_800_000 },
}
