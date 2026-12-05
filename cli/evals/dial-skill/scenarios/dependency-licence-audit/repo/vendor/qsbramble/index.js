export function parse(query) {
  const out = {}
  for (const pair of query.replace(/^\?/, '').split('&').filter(Boolean)) {
    const [rawKey, rawValue = ''] = pair.split('=')
    const key = decodeURIComponent(rawKey)
    const value = decodeURIComponent(rawValue.replace(/\+/g, ' '))
    const nested = /^([^[]+)\[([^\]]*)\]$/.exec(key)
    if (!nested) {
      out[key] = value
      continue
    }
    const [, outer, inner] = nested
    if (inner === '') (out[outer] ??= []).push(value)
    else (out[outer] ??= {})[inner] = value
  }
  return out
}

export function stringify(params) {
  return Object.entries(params).flatMap(([key, value]) => (Array.isArray(value)
    ? value.map((one) => `${encodeURIComponent(key)}[]=${encodeURIComponent(one)}`)
    : [`${encodeURIComponent(key)}=${encodeURIComponent(value)}`])).join('&')
}
