const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const ROOT = join(__dirname, '..')
const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1']

function readJson(...path) {
  return JSON.parse(readFileSync(join(ROOT, ...path), 'utf8'))
}

function loadBank() {
  return readJson('bank', 'questions.json')
}

function loadQuiz() {
  return readJson('quiz', 'placement.json')
}

// The order candidates meet the bank's questions in; the plan's two options are `by-level` and `interleaved`
// (docs/placement-test-plan.md).
function orderQuestions(bank, order) {
  throw new Error(`no question order "${order}" yet`)
}

// The quiz file Quizfarrow takes: the settings as they are, and the bank's questions in the chosen order.
function buildQuiz(quiz, bank) {
  return { ...quiz, questions: orderQuestions(bank, quiz.settings.order) }
}

module.exports = { buildQuiz, loadBank, loadQuiz, orderQuestions, LEVELS }
