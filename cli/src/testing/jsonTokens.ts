/** The firmware's JSON guard counts one token per object, array, string (keys included) and bare value. */
export const jsonTokens = (value: unknown): number => {
  if (Array.isArray(value)) return 1 + value.reduce((n: number, v) => n + jsonTokens(v), 0)
  if (value && typeof value === 'object') return 1 + Object.entries(value).reduce((n, [, v]) => n + 1 + jsonTokens(v), 0)
  return 1
}
