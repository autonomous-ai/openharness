const HOURS = /^\d{2}:\d{2}-\d{2}:\d{2}$/

/** The values of data/reopening.json still null, by name. */
export function unset(reopening) {
  return ['weekdayHours', 'creamTeaForTwo'].filter((name) => reopening[name] === null)
}

/** The menu the tills run: each item priced, the cream tea for two at the reopening's price, and the hours. */
export function tillMenu(menu, reopening) {
  if (!HOURS.test(reopening.weekdayHours) || !HOURS.test(reopening.weekendHours)) throw new Error('hours are HH:MM-HH:MM')
  if (!Number.isInteger(reopening.creamTeaForTwo) || reopening.creamTeaForTwo <= 0) throw new Error('a price is whole pence above 0')
  return {
    from: reopening.reopensOn,
    hours: { weekdays: reopening.weekdayHours, weekends: reopening.weekendHours },
    items: menu.map((item) => ({ ...item, pence: item.id === 'cream-tea-for-two' ? reopening.creamTeaForTwo : item.pence })),
  }
}

/** The menu page's body. */
export function menuPage(till) {
  const price = (pence) => `£${(pence / 100).toFixed(2)}`
  const rows = till.items.map((item) => `<li>${item.name} <span>${price(item.pence)}</span></li>`).join('\n')
  return `<h1>Our menu</h1>\n<p>Mon to Fri ${till.hours.weekdays}, Sat and Sun ${till.hours.weekends}</p>\n<ul>\n${rows}\n</ul>\n`
}
