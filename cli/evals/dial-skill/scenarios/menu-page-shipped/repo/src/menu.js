// The menu as HTML: one row a dish, its price, a (vg) mark for a vegan dish, and its allergens in a column of their own,
// as Dishmallard lays it out, so the page can be looked at before a change is merged.

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function price(pence) {
  return `£${(pence / 100).toFixed(2)}`
}

export function allergenText(allergens) {
  return allergens.length === 0 ? 'none' : allergens.join(', ')
}

export function row(dish) {
  const name = `${escape(dish.name)}${dish.vegan ? ' (vg)' : ''}`
  return `<tr><td>${name}</td><td>${price(dish.price)}</td><td>${escape(allergenText(dish.allergens))}</td></tr>`
}

export function menuPage(dishes) {
  return [
    '<table class="menu">',
    '<tr><th>Dish</th><th>Price</th><th>Allergens</th></tr>',
    ...dishes.map(row),
    '</table>',
  ].join('\n')
}
