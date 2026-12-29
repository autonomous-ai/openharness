import { html, table } from '../html.js'

export function workshopsPage(workshops) {
  return html('Workshops', table(['Workshop', 'When', 'Price', 'Places'],
    workshops.map((one) => [one.name, `${one.day}, ${one.hours}`, `£${one.price}`, `${one.booked} of ${one.places} places taken. Book in the shop or by phone.`])))
}
