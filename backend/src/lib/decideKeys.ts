import { createPublicKey, type KeyObject } from 'node:crypto'

/**
 * The GPU servers that learn how people decide, by name, each with the public half of the key it signs with (CHIEF_DECIDE_SERVERS). Undefined where an
 * entry is wrong: this backend does not start with such a list, so a release that has one leaves the pods of before as they are. Found out with the first
 * request, one entry that was cut short ended it for the people of every server.
 */
export function decideServers(text: string): ReadonlyMap<string, KeyObject> | undefined {
  const keys = new Map<string, KeyObject>()
  for (const one of text.split(',').filter(Boolean)) {
    const [, name, spki] = /^([a-z0-9-]{1,32})=([A-Za-z0-9+/]+={0,2})$/.exec(one) ?? []
    try {
      const key = createPublicKey({ key: Buffer.from(spki ?? '', 'base64'), format: 'der', type: 'spki' })
      if (!name || keys.has(name) || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return undefined
      keys.set(name, key)
    } catch { return undefined }
  }
  return keys
}
