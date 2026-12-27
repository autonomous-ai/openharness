type Brief = {
  working: number
  waiting: number
  away: number
  priority: string
  kind?: string
  name?: string
  line?: string
  group: number
  quota?: string
  ci?: string
  disk?: number
}

// Use the masked labels whole or leave them out. Cutting a name short can point at the wrong person.
function short(value = '') {
  const text = value.trim().replace(/\s+/g, ' ')
  return text.length <= 30 && !/[\[\]!?]|:\/\//.test(text) ? text : ''
}

function capacity(quota: string) {
  const readings = Array.from(quota.matchAll(/\b(Claude|Codex) has (\d{1,3})% left\b/g), ([, provider, left]) => ({
    provider,
    left: Number(left),
  }))
  const low = readings.filter((r) => r.left <= 10).sort((a, b) => a.left - b.left)[0]
  if (!low) return
  const spare = readings.find((r) => r.provider !== low.provider && r.left > 10 && r.left <= 100)
  if (spare)
    return `I’d use ${spare.provider} next while ${low.provider} shows ${low.left}% left. ${spare.provider} still has ${spare.left}%.`
  return `I’d hold new work for ${low.provider} until you check the reset. It shows ${low.left}% left.`
}

// For a requested briefing only. The selected issue comes first. Never read a worker's free text aloud.
export function briefNow(input: Brief): string {
  const { kind, waiting, working, group, away, disk, line = '', ci = '', quota = '' } = input
  const name = input.name === 'Agent' ? '' : short(input.name)
  const priority = short(input.priority)
  if (kind === 'limit')
    return capacity(quota) ?? 'I’d check the reset time before assigning more work. A usage limit came up.'

  if (kind === 'ci' && group > 1)
    return `I’d have ${name || 'one agent'} isolate the failing check and share the fix. ${group} agents reported the same failure.`
  if (kind === 'ci' && name && name !== 'GitHub' && name !== 'GitHub checks')
    return `I’d ask ${name} to find the first error in the failing check.`

  if (kind === 'question' || (!kind && waiting > 0)) {
    if (!name && waiting > 1)
      return `I’d start with the decision that frees the most people. You have ${waiting} questions waiting.`
    const answer = `I’d answer ${name || 'the open question'}`
    const words = (text: string) =>
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
    const topic = words(priority)
    if (topic && ` ${words(line)} `.includes(` ${topic} `)) {
      const queue = waiting > 1 ? ` and you have ${waiting} questions waiting` : ''
      return `${answer} about ${priority} first. That’s your top priority${queue}.`
    }
    if (waiting > 1) return `${answer} first. You have ${waiting} questions waiting.`
    return `${answer} first. One clear decision could get the work moving again.`
  }
  if (kind === 'failed')
    return `I’d check where ${name || 'the agent'} stopped before retrying. Some of the work may already be done.`
  if (kind === 'disk' || (!kind && disk !== undefined && disk < 15))
    return 'I’d free up space on this Mac before the next build. There’s less than 15 GB left.'
  if (kind === 'pace')
    return `I’d ask ${name || 'the agent'} for a progress check. Token use is climbing and I haven’t seen a commit.`
  if (kind === 'budget')
    return `I’d limit new work to ${priority || 'your top priority'} for now. Reported token use is near or above your daily target.`

  const failing = Number(ci.match(/\b(\d+) failing\b/)?.[1])
  if (failing > 0) {
    const affected = failing === 1 ? 'the failing pull request' : `the ${failing} failing pull requests`
    return `I’d hold ${affected}. Check the first error before merging.`
  }
  if (kind === 'ci') return 'I’d open the first failing check. Find out what broke before merging.'
  if (!kind && quota) {
    const advice = capacity(quota)
    if (advice) return advice
  }
  if (away > 0) {
    const first = priority ? `look for progress on ${priority} first` : 'skim the results before starting anything new'
    return `I’d ${first}. ${away} turn${away === 1 ? '' : 's'} finished while you were away.`
  }
  if (kind === 'result')
    return 'I’d review the latest result before assigning more work. It could change what you ask for next.'
  const pending = Number(ci.match(/\b(\d+) pending\b/)?.[1])
  if (pending > 0)
    return `I’d wait for checks on ${pending} pull request${pending === 1 ? '' : 's'} before merging.`
  if (priority) return `I’d stay focused on ${priority}. I see no questions waiting for you.`
  if (working > 0)
    return `I’d let the work continue. ${working === 1 ? 'One agent is' : working + ' agents are'} active and I see no questions waiting.`
  return 'I’d pick the next priority. I see no active work or waiting questions.'
}
