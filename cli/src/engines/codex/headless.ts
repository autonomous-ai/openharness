/** The `source` of a Codex session nobody is at, in its rollout's first record: `codex exec`, and Codex run as another agent's MCP
 *  tool. In a file with no imports: the hook that asks (deviceClaude/stop.ts) runs at the end of every turn. */
export const HEADLESS_SOURCES: ReadonlySet<string> = new Set(['exec', 'mcp'])
