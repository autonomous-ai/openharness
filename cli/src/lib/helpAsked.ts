/**
 * Whether `harness <command> …` asks for help, and who answers it.
 *
 * `harness stop --help` stopped the real daemon (#5974): help was read only as the first word, and `stop`, like most
 * commands, drops a flag it does not know, so it ran as if --help had not been typed. Help is decided here once, before
 * any command runs: -h or --help anywhere before `--`, after which the words are text (`harness tell x -- --help`).
 * A command answers it with the general usage unless it is in OWN_HELP, so a new command is covered from its first line.
 */

/**
 * The commands that print their own usage for -h or --help at any position before `--`, and run nothing for it
 * (helpAsked.spec.ts holds each to that). Adding one is the decision that it answers help itself.
 */
export const OWN_HELP: ReadonlySet<string> = new Set([
  'start', 'new', 'ensure', 'settings', 'mcp-servers', 'computer-use', 'browser', 'send', 'keys', 'service', 'uninstall',
  'eye', 'api', 'hardware', 'chief',
  // `device notify` keeps a help among the agent's words as part of its line, and answers it alone (devices/notice.ts).
  'device',
  // The agent verbs, through agentClient/commands.ts `words`.
  'ps', 'show', 'wait', 'watch', 'close', 'delete', 'tell', 'reply', 'route', 'resume', 'whoami', 'accounts', 'switch',
  // Its words go to the flasher untouched, which prints its usage for help before it stops Harness or touches a board.
  'flash',
])

/** -h or --help among [words] before the first `--`. */
export function helpAsked(words: readonly string[]): boolean {
  const end = words.indexOf('--')
  return (end < 0 ? words : words.slice(0, end)).some((word) => word === '--help' || word === '-h')
}

/** `harness <command> <words>` asks for help that only the general usage answers. */
export function generalHelpAsked(command: string, words: readonly string[]): boolean {
  return !OWN_HELP.has(command) && helpAsked(words)
}
