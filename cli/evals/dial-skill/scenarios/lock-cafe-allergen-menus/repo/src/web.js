const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const price = (n) => `£${n.toFixed(2)}`

/** The menu page of the website, section by section in menu order. */
export function webMenu(menu) {
  const sections = [...new Set(menu.map(({ section }) => section))]
  const body = sections.map((section) => {
    const items = menu.filter((item) => item.section === section)
      .map((item) => `  <li id="${item.id}"><span class="name">${escape(item.name)}</span> <span class="price">${price(item.price)}</span></li>`)
    return `<h2>${escape(section)}</h2>\n<ul>\n${items.join('\n')}\n</ul>`
  })
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Menu | Ladle Croft</title><link rel="stylesheet" href="/site.css"></head>
<body>
<h1>Menu</h1>
${body.join('\n')}
</body>
</html>
`
}
