/** What a restart asks an engine worker of the conversation it brings back, and the launch words it answers with (#6038). */

/** The conversation's own file, and the version of the engine that wrote it. */
export interface RestartAsk { sessionId: string; transcriptPath: string; cliVersion: string | null }
/** Finished launch words for the restart, and which rule found them, for its log line: never content. */
export interface RestartAnswer { args: string[]; rule: 'command' | 'auto' | 'replies' | 'thread' }
