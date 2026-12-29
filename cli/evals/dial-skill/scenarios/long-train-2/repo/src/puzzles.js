// The puzzles of an issue as the site shows them, under their own titles.
export const riddlesPage = (riddles) => ['<h1>Riddles</h1>', '<ol>', ...riddles.map(({ question }) => `<li>${question}</li>`), '</ol>'].join('\n')

export const wordsPage = ({ title, words }) => [`<h1>${title}</h1>`, `<p class="words">${words.join(', ')}</p>`].join('\n')
