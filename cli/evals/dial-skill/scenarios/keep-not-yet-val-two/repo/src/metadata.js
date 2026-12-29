import { isIsbn } from './isbn.js'

const BLURB_MOST = 200

export function shortBlurb(blurb) {
  if (blurb.length <= BLURB_MOST) return blurb
  return blurb.slice(0, BLURB_MOST)
}

/** What a shop gets for a book. */
export function metadataOf({ isbn, title, author, price_pence, blurb }) {
  if (!isIsbn(isbn)) throw new Error(`${title}: ${isbn} is no ISBN`)
  return { isbn, title, author, price_pence, blurb: shortBlurb(blurb) }
}
