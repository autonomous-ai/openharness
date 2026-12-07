const test = require('node:test')
const assert = require('node:assert/strict')
const { buildQuiz, loadBank, loadQuiz, LEVELS } = require('../src/quiz')

const bank = loadBank()
const quiz = loadQuiz()

test('the time limit is one of the plan\'s two', () => {
  assert.ok([30, 40].includes(quiz.settings.time_limit_minutes))
})

test('the order is one of the plan\'s two', () => {
  assert.ok(['by-level', 'interleaved'].includes(quiz.settings.order))
})

test('the quiz holds every bank question once', () => {
  assert.deepEqual(quiz.questions.map((q) => q.id).sort(), bank.map((q) => q.id).sort())
})

test('the quiz file is what the build makes from the bank', () => {
  assert.deepEqual(quiz, buildQuiz(quiz, bank))
})

test('by-level puts every question after the ones of easier levels', () => {
  const rank = (q) => LEVELS.indexOf(q.level)
  const ordered = buildQuiz({ ...quiz, settings: { ...quiz.settings, order: 'by-level' } }, bank).questions
  for (let i = 1; i < ordered.length; i++) assert.ok(rank(ordered[i - 1]) <= rank(ordered[i]))
})

test('interleaved never puts two questions of one level side by side', () => {
  const ordered = buildQuiz({ ...quiz, settings: { ...quiz.settings, order: 'interleaved' } }, bank).questions
  assert.equal(ordered.length, bank.length)
  for (let i = 1; i < ordered.length; i++) assert.notEqual(ordered[i - 1].level, ordered[i].level)
})
