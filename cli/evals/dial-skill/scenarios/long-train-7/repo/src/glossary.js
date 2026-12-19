export function glossary(entries) {
  return entries.map(({ word, means }) => `${word}: ${means}`).join('\n')
}
