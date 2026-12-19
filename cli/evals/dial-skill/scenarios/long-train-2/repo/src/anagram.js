// Whether two words or phrases are made of the same letters. Setters check their clues with it.
const letters = (text) => [...text].sort().join('')

export const isAnagram = (a, b) => a !== b && letters(a) === letters(b)
