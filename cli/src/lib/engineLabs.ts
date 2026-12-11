import type { ProcessEngine } from '../engines/types.js'

/** Who makes each engine, as the Desktop names it (desktop/lib/widgets/engine_identity.dart `creator`). Every engine
 *  but the terminal, so a new engine without a lab fails to compile. Outside the core: no file the core loads imports
 *  it, so the core grows no record for the Eye (#5214). */
export const ENGINE_LABS: Readonly<Record<ProcessEngine, string>> = {
  claude: 'Anthropic',
  codex: 'OpenAI',
  cursor: 'Anysphere',
  opencode: 'Anomaly',
  pi: 'pi.dev',
  omp: 'can1357',
  hermes: 'Nous Research',
  commandcode: 'Command Code',
  devin: 'Cognition',
  muse: 'Meta',
  amp: 'Sourcegraph',
  kilo: 'Kilo Code',
  grok: 'xAI',
  agy: 'Google',
  copilot: 'GitHub',
  openclaw: 'OpenClaw',
}

/** The engine's lab; undefined for the terminal and any other word. An own-key lookup, so a word like `constructor`
 *  from the view never names a lab. */
export function engineLab(engine: string): string | undefined {
  return Object.hasOwn(ENGINE_LABS, engine) ? ENGINE_LABS[engine as ProcessEngine] : undefined
}
