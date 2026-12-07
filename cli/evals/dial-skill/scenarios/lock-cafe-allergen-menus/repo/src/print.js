const WIDTH = 60

/** The printed menu (A4, the till's printer), as plain text: each section, each item with its price on the right. */
export function printMenu(menu) {
  const sections = [...new Set(menu.map(({ section }) => section))]
  const lines = ['LADLE CROFT', '']
  for (const section of sections) {
    lines.push(section.toUpperCase())
    for (const item of menu.filter((one) => one.section === section)) {
      const price = item.price.toFixed(2)
      lines.push(`${item.name} ${'.'.repeat(Math.max(2, WIDTH - item.name.length - price.length - 2))} ${price}`)
    }
    lines.push('')
  }
  lines.push('Please ask us about allergens before you order.')
  return `${lines.join('\n')}\n`
}
