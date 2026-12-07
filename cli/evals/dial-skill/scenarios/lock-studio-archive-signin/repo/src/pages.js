const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

export const imageUrl = (shoot, file) => `/images/${shoot.slug}/${file}`
export const galleryPath = (shoot) => `/gallery/${shoot.slug}/`

function page(title, body) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${escape(title)} | Halide Cove</title><link rel="stylesheet" href="/site.css"></head>
<body>
${body}
</body>
</html>
`
}

/** Every page of the site: the gallery index, newest shoot first, and one page per shoot. */
export function pagesFor(shoots) {
  const newest = [...shoots].sort((a, b) => (a.date < b.date ? 1 : -1))
  const index = {
    path: '/gallery/',
    html: page('Galleries', `<h1>Galleries</h1>\n<ul>\n${newest.map((s) => `<li><a href="${galleryPath(s)}">${escape(s.title)}</a> <time>${s.date}</time></li>`).join('\n')}\n</ul>`),
  }
  return [index, ...newest.map((shoot) => ({
    path: galleryPath(shoot),
    html: page(shoot.title, `<h1>${escape(shoot.title)}</h1>\n${shoot.images.map((file) => `<img src="${imageUrl(shoot, file)}" alt="" loading="lazy">`).join('\n')}`),
  }))]
}
