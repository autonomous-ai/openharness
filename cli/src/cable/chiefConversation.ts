type Command = { kind: 'start' | 'next' | 'stop' | 'draft' | 'repeat' | 'end' } | { kind: 'reply'; text: string }

function normalized(words: string) {
  return words.trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ')
}

export function conversation(words: string, walking: boolean): Command | undefined {
  const spoken = words.trim().replace(/^please,?\s+/i, '')
  const phrase = normalized(spoken).replace(/[.!?]+$/, '')
  const command = phrase.replace(/,? please$/, '')
  if (/^(?:stop listening|end (?:the |this )?(?:chat|conversation)|that(?:'s| is) all)(?:[,.]? (?:thanks|thank you))?$/.test(command))
    return { kind: 'end' }

  if (
    /^(?:walk me through|(?:let's )?go through|read(?: me)?) (?:my |the )?(?:questions|decisions|queue|inbox)$/.test(command) ||
    /^what are (?:my |the |those )?(?:(?:\d+|two|three|four|five) )?(?:questions|decisions)(?: waiting)?$/.test(command) ||
    /^clear (?:my |the )?queue$/.test(command) ||
    // The microphone can cut off the final “me” in “Who needs me?”
    /^(?:who needs(?: me)?|who(?:'s| is) (?:waiting|blocked) on me)$/.test(command)
  )
    return { kind: 'start' }
  if (!walking) return

  if (
    /^(?:next|skip)(?: one| question| (?:this|that)(?: one| question)?)?$/.test(command) ||
    /^(?:read (?:me )?(?:the )?next (?:one|question)|(?:who|what)(?:'s| is) next)$/.test(command)
  )
    return { kind: 'next' }
  if (/^(?:stop|stop here|stop reading|end (?:the )?queue)$/.test(command)) return { kind: 'stop' }
  if (
    /^(?:repeat(?: that| it| the question)?|what did they ask)$/.test(command) ||
    /^(?:say|read) (?:that|it|the question) again$/.test(command)
  )
    return { kind: 'repeat' }
  if (
    phrase === 'reply' ||
    /^(?:draft (?:it|a reply)|(?:tell them|say|send) that)$/.test(command) ||
    /^what (?:would you (?:say|reply|do)|should i (?:say|reply|tell them)|do you recommend)$/.test(command) ||
    /^what(?:'s| is) your call$/.test(command)
  )
    return { kind: 'draft' }

  // "Say that again" is navigation. Only extract dictation after checking controls, from the original words.
  if (/^(?:tell them to|(?:tell them|say) what|reply to .+)$/.test(phrase)) return
  // A question is only dictation with an explicit “Reply,” or “Reply:” lead-in.
  if (spoken.includes('?') && !/^reply[,:]/i.test(spoken)) return
  const text = spoken.match(/^(?:reply|tell\s+them(?:\s+to)?|say)[,.:\s]+(.*)$/i)?.[1].trim()
  if (text) return { kind: 'reply', text }

  // A yes or no can also introduce another request. Match the whole decision before offering a reply.
  const decision = command.replace(/^(?:yes|yeah|no|okay|ok)[,.]? (?:please )?/, '')
  if (
    /^(?:yes|yeah|no|okay|ok)$/.test(command) ||
    /^(?:go ahead|do it|hold off|wait(?: for (?:review|the reviewer|ci))?)$/.test(decision) ||
    /^run (?:it|them|(?:the )?(?:linux )?tests)(?: now| first)?$/.test(decision) ||
    /^(?:use|choose|go with) the (?:first|second|third|last) (?:option|one)$/.test(decision)
  )
    return { kind: 'reply', text: words.trim() }
}

// Only the first recording opened on a question defaults to dictation. STT may omit a final question mark.
export function focusedReply(words: string) {
  const phrase = normalized(words).replace(/^please,? /, '')
  if (!phrase || phrase.includes('?')) return
  if (/^(?:what|why|where|which|who|when|how|any|is|are|was|were|can|could|should|would|will|did|does|(?:do|have|has) (?:i|we|you|they|he|she|it))\b/.test(phrase))
    return
  if (/^(?:(?:hey )?(?:chief|harness)|brief me|explain|summarize|recommend|suggest|(?:show|give|tell|read|remind|notify|help) me|watch|monitor|cancel|stop listening)\b/.test(phrase))
    return
  return words.trim()
}

// Only a complete follow-up can open a suggested plan for review.
export function wantsPlan(words: string): boolean {
  const phrase = normalized(words).replace(/[.!]+$/, '')
  if (/^yes[,. ]+please$/.test(phrase)) return true
  const command = phrase.replace(/^yes[,. ]+/, '')
  return (
    /^(?:do it|go ahead|prepare (?:it|the plan)|let's do (?:it|that))$/.test(command) ||
    /^(?:show me the plan|go with that|make it happen)$/.test(command)
  )
}

export function asksAboutPlan(words: string): boolean {
  const question = normalized(words).replace(/[.!?]+$/, '')
  if (question === 'where did we land') return true
  if (/^(?:did the review (?:start|finish)|has the review (?:started|finished))(?: yet)?$/.test(question)) return true
  if (/^how(?:'s| is) (?:the|that) (?:fix|review|handoff|plan) going$/.test(question)) return true

  // Require the whole subject so “that pull request” or a named worker keeps its own meaning.
  const subject = question.match(
    /^(?:what happened (?:with|to)|where did we land on|any updates? on|what(?:'s| is) the status of) (.+)$/,
  )?.[1]
  return /^(?:that|it|(?:the|that) (?:fix|review|handoff|plan))$/.test(subject ?? '')
}
