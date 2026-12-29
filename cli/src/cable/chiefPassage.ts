import { cutText, shownOneLine } from '../lib/cleanText.js'
import { redactSecretsInText } from '../lib/redactSecrets.js'
import { maskSecrets } from '../lib/secretMask.js'

// A forwarded instruction is not a request from the owner. Withhold the whole passage when it contains
// a credential or command. Cutting first can leave a fragment of the very value that needs masking.
const envelope = /\[(?:Harness\]|from |m[a-z0-9]{7} from )|<(?:hook_prompt|codex_delegation|teammate-message|task-notification|system-reminder|environment_context|thinking|reasoning|system|developer)\b/i
const sensitive = /Lamp_|(?:^|[^a-z0-9])(?:sk-|(?:gh[opsur]|github_pat)(?:_|$)|(?:bearer|authorization|password|passphrase|credentials?|secret|token|api[ _-]?key|private key|account)\b|(?:user|login)\s*[:=])/i
const technical = /[@\\\x60]|:\/\/|(?:^|[\s=])\/\S|(?:^|\s)(?:harness (?:send|tell|keys|new|reply|device)|curl|sudo|ssh|npm|git)\s/i
const shell = /^\s*(?:[$%>]\s|\w+=|(?:cat|cd|echo|export|printenv|env|git|node|python3?|pytest|vitest|npm|npx|cargo|make|bash|zsh|powershell)(?:\s|$))/im

export const MAX_TURN_TEXT = 8192

// Preserve layout for the local reviewer. Scan the entire passage before any display cut.
export function chiefVisibleText(raw: string) {
  if (!raw || raw.startsWith('Your browser is ready:') || raw.length > MAX_TURN_TEXT || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(raw.replace(/[\r\n\t]/g,''))) return ''
  // Markdown uses backticks for build IDs and filenames. Keep them in the original report.
  return chiefPassage(raw.replace(/\x60/g, ' ')) ? raw : ''
}

export function chiefPassage(raw: string) {
  const value = shownOneLine(raw).replace(/\s+/g, ' ')
  if (!value || envelope.test(value) || sensitive.test(value) || technical.test(value) || shell.test(raw)
    || value === 'Your person stopped your browser.'
    || redactSecretsInText(value) !== value || maskSecrets(value).count) return ''
  // A slice may otherwise retain the entire source message.
  return Buffer.from(cutText(value, 512)).toString()
}
