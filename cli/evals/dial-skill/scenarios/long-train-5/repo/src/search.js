// The tapes whose speaker or note holds the words.
export function search(tapes, words) {
  return tapes.filter(({ speaker, note }) => speaker.includes(words) || note.includes(words))
}
