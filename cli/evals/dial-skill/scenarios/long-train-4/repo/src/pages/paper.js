import { html, price, table } from '../html.js'

export function paperPage(paper) {
  return html('Paper', table(['Code', 'Paper', 'Sheet', 'Weight', 'Grain', 'Price a sheet'],
    paper.map((one) => [one.code, one.name, one.size, `${one.grams} g`, one.grain, price(one)])))
}
