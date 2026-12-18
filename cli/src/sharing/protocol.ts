/** A guest's read of a shared agent's Chat, `{requestId, agentId, before?}` in `observer_frame`, answered by `CHAT_PAGE`
 *  (#5676). */
export const CHAT_READ = 'observer_chat_read'
/** A page of that Chat, `{requestId, events, before?, more}`, or `{requestId, error}`. */
export const CHAT_PAGE = 'observer_chat_page'
/** The owner's live push of a shared agent's Chat, `{agentId, events}`, with no request. */
export const CHAT_EVENTS = 'observer_chat_events'
/** A guest's message to a shared agent, `{requestId, agentId, content}`: input, so it rides `observer_input` (input.ts). */
export const CHAT_SEND = 'observer_chat_send'
/** Its answer, `{requestId, ok: true}`, or `{requestId, error}`. */
export const CHAT_SEND_RESULT = 'observer_chat_send_result'
/** The guest's computer's word that its window dropped a page or push of that Chat for its budget, `{agentId}` and
 *  nothing else: the phone reads the newest page again. Never the owner's (remoteWindows.ts). */
export const CHAT_GAP = 'observer_chat_gap'

/** Application extension; the byte-identical E2EE cryptographic core remains unchanged. */
export const SHARE_REQUEST_TYPES = new Set(['harness_share_list', 'harness_share_invite', 'harness_share_remove',
  'harness_share_link', 'harness_share_comments', 'harness_share_comment_post', 'harness_share_comment_remove', 'harness_share_rosters',
  // A share window for one of the account's own remote apps (remoteWindows.ts): it names the share and its owner's machine.
  'shared_window_open',
  // A shared agent's Chat, read and sent from the app through its window: sealed by every client as the window's open
  // is, so the guest's computer never reads a turn or a message in the clear.
  CHAT_READ, CHAT_SEND])
export const SHARE_RESULT_TYPES = new Set([...SHARE_REQUEST_TYPES].map(type => `${type}_result`))
