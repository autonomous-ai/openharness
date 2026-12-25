/** [text] with the [home] folder written `~`: a log's line and a log export name nobody by it. */
export function blankHome(text: string, home: string): string {
  const folder = home.replace(/[\\/]+$/, '')
  // A root holds every path: it names no one, and blanking it would hide where each file is.
  if (!folder || /^[A-Za-z]:$/.test(folder)) return text
  // A log written as JSON doubles each `\` of a Windows home.
  const spellings = [...new Set([folder.replaceAll('\\', '\\\\'), folder])]
  const literal = spellings.map((spelling) => spelling.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  // The home as a whole folder, as `home_rule` in the menu-bar app's `log.rs`: `/Users/al` leaves `/Users/alice` alone.
  // It ends where a character no folder name holds follows, or the text ends, after any dots that end a sentence.
  return text.replace(new RegExp(`(?:${literal})(?=\\.*(?:[^A-Za-z0-9_.-]|$))`, 'g'), '~')
}
