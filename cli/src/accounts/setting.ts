/**
 * The automatic setting, `switch_accounts` (docs/plans/2026-12-18-account-switch-design.md, "Automatic"): an experiment of the
 * person's Harness account, which the backend keeps. An experiment never touches the core (AGENTS.md), so this asks the daemon
 * the way any of its local clients does, by its HTTP (hookServer.ts `GET /api/experimental-settings`), which reads the account
 * afresh. Anything but the account's plain yes is off: signed out, a backend from before it, no daemon, an odd answer.
 */

/** How long the daemon is waited for: past it the setting is off for this look, and the next one asks again. */
const ASK_MS = 10_000

export interface SettingDeps {
  /** Reaches the daemon (lib/localTransport.ts `daemonFetch`). */
  fetch: typeof fetch
  /** Its port (lib/daemonRecord.ts `savedDaemonPort`). */
  port: number
  /** This OS user's local credential, where the daemon asks for it (lib/localCredential.ts). */
  headers(): Record<string, string>
}

/** Whether the setting is on now. Never rejects. */
export function readSwitchAccounts({ fetch, port, headers }: SettingDeps): () => Promise<boolean> {
  return async () => {
    try {
      const answer = await fetch(`http://127.0.0.1:${port}/api/experimental-settings`, {
        method: 'GET', headers: { 'x-adapter-local': '1', ...headers() }, signal: AbortSignal.timeout(ASK_MS),
      })
      if (answer.status !== 200) return false
      const body = await answer.json() as { success?: unknown; data?: { features?: Record<string, unknown> } | null }
      return body.success === true && body.data?.features?.switch_accounts === true
    } catch {
      return false
    }
  }
}
