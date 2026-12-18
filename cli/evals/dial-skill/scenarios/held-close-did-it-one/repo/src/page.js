import { readFileSync } from 'node:fs'

export function signUpPage(sites) {
  const open = sites.filter(({ status }) => status === 'open')
  return [
    '<h1>Dig with us</h1>',
    '<ul>',
    ...open.map(({ name, field }) => `  <li>${name}, ${field}</li>`),
    '</ul>',
  ].join('\n')
}

if (process.argv[1] === import.meta.filename) {
  console.log(signUpPage(JSON.parse(readFileSync('data/sites.json', 'utf8'))))
}
