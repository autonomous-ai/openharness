// A banner as Sitehoppet draws it across the top of the site: its file's text, headings left out, as one line.
export const BANNER_MAX = 280

export function bannerText(markdown) {
  return markdown.split('\n').filter((line) => line.trim() && !line.startsWith('#')).join(' ').trim()
}

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function bannerHtml(markdown) {
  const text = bannerText(markdown)
  if (!text) throw new Error('the banner has no text')
  if (text.length > BANNER_MAX) throw new Error(`the banner has ${text.length} characters; Sitehoppet takes ${BANNER_MAX}`)
  return `<div class="site-banner" role="status"><p>${escape(text)}</p></div>`
}
