import { html, price, table } from '../html.js'

export function toolsPage(tools) {
  return html('Tools', table(['Code', 'Tool', 'Price', ''],
    tools.map((one) => [one.code, one.name, price(one), one.stock > 0 ? 'In stock' : 'Back soon'])))
}
