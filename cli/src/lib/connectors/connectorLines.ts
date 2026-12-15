import { BACKEND_LINES, type BackendLineKind } from '../backendLine.js'
import type { KnownLines } from '../knownLine.js'

/** The fixed token a connections line is logged and matched by (#5378). */
export type ConnectorLineKind = BackendLineKind
  // store.ts
  | 'unknown_connection' | 'foreign_folder' | 'unreadable_settings' | 'open_settings' | 'invalid_settings'
  | 'settings_too_large' | 'invalid_lock' | 'lock_busy' | 'invalid_fields' | 'invalid_headers' | 'not_https'
  | 'invalid_connection' | 'unknown_source' | 'invalid_expiry' | 'invalid_server' | 'no_access_token' | 'storage_symlink'
  // gateway.ts
  | 'harness_signed_out' | 'grant_gone' | 'harness_sign_in_expired' | 'harness_unexpected' | 'gateway_no_token'
  | 'gateway_not_started' | 'sign_in_failed' | 'gateway_unexpected' | 'sign_in_late'
  // oauth.ts
  | 'service_unreachable' | 'server_answered' | 'no_sign_in_metadata' | 'not_redirect' | 'no_local_address'
  | 'no_registration' | 'registration_refused' | 'no_token' | 'no_pkce' | 'no_redirect_needed' | 'sign_in_unconfirmed'
  | 'sign_in_cancelled' | 'sign_in_incomplete'
  // renew.ts
  | 'not_connected' | 'account_expired' | 'no_account_token'
  // connect.ts
  | 'service_unavailable' | 'sign_in_ended' | 'signs_in_itself' | 'wrong_redirect' | 'server_name_missing'
  | 'service_name_missing' | 'api_key_missing'
  // elsewhere.ts
  | 'claude_busy' | 'codex_busy' | 'claude_stuck' | 'codex_stuck' | 'claude_unrecorded' | 'codex_unrecorded' | 'elsewhere_unsupported' | 'engine_unknown'
  | 'codex_missing' | 'codex_install_failed' | 'claude_missing' | 'codex_remove_failed' | 'plugin_unknown'
  // rest.ts
  | 'unknown_encoding'

/**
 * The connections area's one place for its words (#5378). One table for the three classes, as oauth and the gateway
 * say some lines alike and `instanceof ConnectorError` holds for all. The backend's lines come in by a spread, not a
 * copy, so they stay the backend's.
 */
export const CONNECTOR_LINES: KnownLines<ConnectorLineKind> = {
  ...BACKEND_LINES,
  // store.ts
  unknown_connection: 'Unknown connection.',
  foreign_folder: 'Connections must be stored in your own directory, without a symlink.',
  unreadable_settings: 'Cannot read connection settings.',
  open_settings: 'Connection settings must be private, regular files owned by you.',
  invalid_settings: 'Invalid connection settings.',
  settings_too_large: 'Connection settings are too large.',
  invalid_lock: 'Invalid connection lock.',
  lock_busy: 'Another connection operation is still running. Try again.',
  invalid_fields: 'Invalid connection fields.',
  invalid_headers: 'Invalid connection headers.',
  not_https: 'Use an https:// address for the server.',
  invalid_connection: 'Invalid connection.',
  unknown_source: 'Unsupported connection source.',
  invalid_expiry: 'Invalid connection expiry.',
  invalid_server: 'Invalid connection server.',
  no_access_token: 'No access token was supplied.',
  storage_symlink: 'Connection storage must not be a symlink.',
  // gateway.ts
  harness_signed_out: 'Sign in to Harness first (harness login) to connect this service.',
  grant_gone: 'This account needs to be connected again in Connections.',
  harness_sign_in_expired: 'Your Harness sign-in has expired. Run harness login, then try again.',
  harness_unexpected: 'Harness sent an unexpected answer.',
  gateway_no_token: 'The connector service did not return a token.',
  gateway_not_started: 'The connector service could not start this sign-in.',
  sign_in_failed: 'The sign-in did not finish. Try again.',
  gateway_unexpected: 'The connector service sent an unexpected answer.',
  sign_in_late: 'The sign-in was not finished in time.',
  // oauth.ts
  service_unreachable: 'Could not reach the service. Check the connection and try again.',
  server_answered: 'The server answered {status}. Check the address.',
  no_sign_in_metadata: 'This server does not say how to sign in.',
  not_redirect: 'This is not the sign-in address.',
  no_local_address: 'Could not open a local sign-in address.',
  no_registration: 'This service does not let a computer register itself.',
  registration_refused: 'The service refused to register Harness on this computer.',
  no_token: 'The service did not issue a token.',
  no_pkce: 'This service does not support a secure sign-in from a computer.',
  no_redirect_needed: 'This sign-in needs no address.',
  sign_in_unconfirmed: 'The sign-in could not be confirmed. Try again.',
  sign_in_cancelled: 'The sign-in was cancelled.',
  sign_in_incomplete: 'The service did not complete the sign-in.',
  // renew.ts
  not_connected: 'Not connected. Open harness connections to connect an account.',
  account_expired: 'This account has expired. Reconnect it in Connections.',
  no_account_token: 'This connection has no account token.',
  // connect.ts
  service_unavailable: 'This service is not available. Run harness login to see every service.',
  sign_in_ended: 'This sign-in has ended. Try again.',
  signs_in_itself: 'This service finishes its sign-in on its own.',
  wrong_redirect: 'This is not the sign-in address. Try again.',
  server_name_missing: 'Give the server a name.',
  service_name_missing: 'Give the service a name.',
  api_key_missing: 'Paste the API key.',
  // elsewhere.ts: fixed per engine and case; the command's words and minutes are the status pages' (#5378)
  claude_busy: 'Claude Code is busy with a command. Try again in a minute.',
  codex_busy: 'Codex is busy with a command. Try again in a minute.',
  claude_stuck: 'Claude Code is busy with a command. If it does not end, restart this computer.',
  codex_stuck: 'Codex is busy with a command. If it does not end, restart this computer.',
  claude_unrecorded: 'Harness could not write its data folder, so it did not run Claude Code.',
  codex_unrecorded: 'Harness could not write its data folder, so it did not run Codex.',
  elsewhere_unsupported: 'Only Gmail, Google Calendar, Google Drive and Microsoft 365 connect through Claude or Codex.',
  engine_unknown: 'Choose Claude or Codex.',
  codex_missing: 'Codex is not installed on this computer.',
  codex_install_failed: 'Codex could not install its plugin. Sign in to Codex with ChatGPT, then try again.',
  claude_missing: 'Claude Code is not installed on this computer.',
  codex_remove_failed: 'Codex could not remove its plugin. Try again.',
  plugin_unknown: 'Choose one of this service\'s plugins.',
  // rest.ts: the encoding a server named is outside text, never said (#5378)
  unknown_encoding: 'This connection asked for an encoding this version of Harness does not know. Update Harness.',
}
