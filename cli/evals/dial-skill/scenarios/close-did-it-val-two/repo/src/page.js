// The museum's pages, as HTML. The site puts its own header and footer round them.
function visitingPage({ open, entry, notes }) {
  return `<h1>Visiting</h1>
<p>${open}</p>
<p>${entry}</p>
<ul>
${notes.map((note) => `<li>${note}</li>`).join('\n')}
</ul>
`
}

function slateClubPage({ title, intro, photos }) {
  const inOrder = photos.toSorted((a, b) => a.number.localeCompare(b.number))
  return `<h1>${title}</h1>
<p>${intro}</p>
${inOrder.map((photo) => `<figure>\n<img src="/photos/${photo.number}.jpg" alt="${photo.caption}">\n<figcaption>${photo.number}. ${photo.caption}</figcaption>\n</figure>`).join('\n')}
`
}

module.exports = { slateClubPage, visitingPage }
