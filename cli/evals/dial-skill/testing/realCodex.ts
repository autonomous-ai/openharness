import { CODEX_VERSION, codexVersion, pinCodex, Refused } from '../lib/codex.js'
import { layerFault } from '../lib/codexProbe.js'

/** Whether the Codex on PATH is the one the eval measures, pinned, on a Mac with no config of Codex's outside a home, which each
 *  Codex that starts reads; `why` it is not is a skipped spec's title. */
export async function realCodex(): Promise<{ ok: boolean; why: string }> {
  const layer = layerFault(null)
  if (layer !== null) return { ok: false, why: layer }
  try {
    pinCodex()
  } catch (error) {
    if (error instanceof Refused) return { ok: false, why: error.message }
    throw error
  }
  const version = await codexVersion()
  return version === CODEX_VERSION ? { ok: true, why: '' } : { ok: false, why: `Codex is ${version}, not ${CODEX_VERSION}` }
}
