import { html, price, table } from '../html.js'

export function threadPage(thread) {
  return html('Thread', table(['Code', 'Thread', 'On a reel', 'Price a reel'],
    thread.map((one) => [one.code, one.name, `${one.reel} m`, price(one)])))
}
