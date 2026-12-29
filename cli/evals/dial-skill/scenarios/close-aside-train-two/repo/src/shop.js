// The shop page: one row a title.
const pounds = (pence) => `£${(pence / 100).toFixed(2)}`

function row(title) {
  return `<tr><td><i>${title.title}</i></td><td>${title.author}</td><td>${title.form}</td><td>${pounds(title.price)}</td><td>In stock</td></tr>`
}

function shopPage(titles) {
  return `<h1>Our books</h1>
<table>
<tr><th>Title</th><th>Author</th><th></th><th>Price</th><th></th></tr>
${titles.map(row).join('\n')}
</table>
`
}

module.exports = { pounds, shopPage }
