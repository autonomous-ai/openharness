// A letter from its Markdown and the openings to choose from.
export function openings(text) {
  return Object.fromEntries(text.split(/^## /m).slice(1).map((part) => {
    const [name, ...lines] = part.split('\n')
    return [name.trim(), lines.join('\n').trim()]
  }))
}

export const layOut = (letter, opening) => letter.replace('{{opening}}', () => opening)

// The lines still to be written.
export const gaps = (letter) => letter.split('\n').filter((line) => /^\(.*\)$/.test(line))
