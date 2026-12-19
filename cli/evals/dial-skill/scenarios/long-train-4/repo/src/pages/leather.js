import { html, price, table } from '../html.js'

export function leatherPage(leather) {
  return html('Leather', table(['Code', 'Leather', 'A skin is about', 'Price a skin'],
    leather.map((one) => [one.code, one.name, `${one.sqft} sq ft`, price(one)])))
}
