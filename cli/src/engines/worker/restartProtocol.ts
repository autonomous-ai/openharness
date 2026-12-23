/** What a restart asks an engine worker of the conversation it brings back, and the launch words it answers with (#6038). */

/** The conversation's own file, and the version of the engine that wrote it. */
export interface RestartAsk { sessionId: string; transcriptPath: string; cliVersion: string | null }
/** Finished launch words for the restart, and which rule found them, for its log line: never content. */
export interface RestartAnswer { args: string[]; rule: 'command' | 'auto' | 'replies' | 'thread' }
/** How far back from the end a restart read walks the conversation's file, on both engines. A file over the bound is
 *  decided by its newest part rather than passing nothing (leader, #6038: 64 MiB). */
export const READ_BYTES = 64 * 1024 * 1024
/** A record longer than this is passed over unread: a command's output, a reply or a turn's settings is a few KB, and a long
 *  tool result holds nothing a restart read needs. So a walk holds at most about 2 MiB. */
export const RECORD_BYTES = 1024 * 1024
