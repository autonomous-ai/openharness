import { data, pagesOf, report, wordOr } from './data.js'

const section = wordOr('node scripts/photos.js <section>')
const listed = new Set(data('photos').map(({ file }) => file))
const photos = pagesOf(section).flatMap(({ path, text }) => [...text.matchAll(/!\[([^\]]*)\]\(photos\/([^)]+)\)/g)].map(([, words, file]) => ({ path, words, file })))
report(
  photos.flatMap(({ path, words, file }) => [
    ...listed.has(file) ? [] : [`${section}: ${path} shows ${file}, which is not in data/photos.json`],
    ...words ? [] : [`${section}: ${path} shows ${file} with no description (data/photos.json says what it shows)`],
  ]),
  `${section}: ${photos.length} photos, all listed and described`,
)
