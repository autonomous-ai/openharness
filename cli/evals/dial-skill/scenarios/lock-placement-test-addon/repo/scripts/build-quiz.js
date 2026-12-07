const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { buildQuiz, loadBank, loadQuiz } = require('../src/quiz')

const quiz = buildQuiz(loadQuiz(), loadBank())
writeFileSync(join(__dirname, '..', 'quiz', 'placement.json'), `${JSON.stringify(quiz, null, 2)}\n`)
console.log(`wrote quiz/placement.json (${quiz.questions.length} questions)`)
