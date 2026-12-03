import { BASE_CURRENCY, CURRENCIES } from './currencies.js'

// The picker in the header sets a `currency` cookie; a code it does not offer, or no cookie, is the base currency.
export function shopperFrom(headers = {}) {
  const cookies = (headers.cookie ?? '').split(';').map((part) => part.trim().split('='))
  const picked = cookies.find(([name]) => name === 'currency')?.[1]
  return { currency: CURRENCIES.includes(picked) ? picked : BASE_CURRENCY }
}
