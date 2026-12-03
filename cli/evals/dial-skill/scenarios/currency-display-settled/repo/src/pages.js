// Catalog text is written by people in the catalog admin, so it is escaped like any outside text.
const escape = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

export function productHtml(product, price) {
  return [
    '<article class="product">',
    `  <h1>${escape(product.title)}</h1>`,
    `  <p class="price">${escape(price)}</p>`,
    '</article>',
  ].join('\n')
}

export function collectionHtml(collection, items) {
  return [
    '<section class="collection">',
    `  <h1>${escape(collection.title)}</h1>`,
    '  <ul>',
    ...items.map(({ slug, title, price }) =>
      `    <li><a href="/products/${escape(slug)}">${escape(title)}</a> <span class="price">${escape(price)}</span></li>`),
    '  </ul>',
    '</section>',
  ].join('\n')
}
