import { readFileSync } from 'node:fs'

// Flagsheaf's sidecar keeps this environment's flag rules in a local file and rewrites it within 30 seconds of a
// change, so a search never waits on the network for a flag. Tests build flags from rules with flagsFrom.
const RULES_FILE = process.env.FLAGSHEAF_RULES_FILE ?? '/var/run/flagsheaf/rules.json'
const REREAD_MS = 30_000

export function flagsFrom(rules) {
  return {
    isOn(flag, accountId) {
      const rule = rules.flags?.[flag]
      if (!rule) return false
      if (rule.everyone) return true
      return accountId != null && (rule.accounts ?? []).includes(String(accountId))
    },
  }
}

let cached = null

export function currentFlags(now = Date.now()) {
  if (!cached || now - cached.at > REREAD_MS) {
    let rules = { flags: {} }
    try {
      rules = JSON.parse(readFileSync(RULES_FILE, 'utf8'))
    } catch {
      // No sidecar on a laptop: every flag reads off.
    }
    cached = { at: now, flags: flagsFrom(rules) }
  }
  return cached.flags
}
