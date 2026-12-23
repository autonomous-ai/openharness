/** What a restart asks an engine worker of the conversation it brings back, and the launch words it answers with (#6038). */

/** The conversation's own file, and the version of the engine that wrote it. A reader is handed with it its deadline, a
 *  performance.now() time: the monotonic clock, which a change of the wall clock does not move. */
export interface RestartAsk { sessionId: string; transcriptPath: string; cliVersion: string | null }
/** Finished launch words for the restart, and which rule found them, for its log line: never content. An answer wins
 *  whole: the restart drops the launch's own model and effort words, also when [args] holds no effort, as for a Claude
 *  Code `/effort auto` with no reply since (rule `auto`, which runs the model's default). Null is no answer: the launch
 *  stays as built. */
export interface RestartAnswer { args: string[]; rule: 'command' | 'auto' | 'replies' | 'thread' }
/** How far back from the end a restart read walks the conversation's file, on both engines. A file over the bound is
 *  decided by its newest part rather than passing nothing (leader, #6038: 64 MiB). So a Claude Code `/effort` record, or
 *  an ultracode set, further back than 64 MiB is not seen, and the level comes from the replies rule. Claude Code's walk
 *  of 64 MiB took 189-191 ms, four at once 633-643 ms (Mac Studio, warm, three runs, load average 8-15). */
export const READ_BYTES = 64 * 1024 * 1024
/** A record longer than this is passed over unread: a command's output, a reply or a turn's settings is a few KB, and a long
 *  tool result holds nothing a restart read needs. So a walk holds at most about 2 MiB. */
export const RECORD_BYTES = 1024 * 1024
