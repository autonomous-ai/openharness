import assert from 'node:assert/strict'
import { test } from 'node:test'
import { menuPage, tillMenu, unset } from '../src/menu.js'

const MENU = [{ id: 'scone', name: 'Scone', pence: 425 }, { id: 'cream-tea-for-two', name: 'Cream tea for two', pence: null }]
const SET = { reopensOn: '2027-03-06', weekdayHours: '10:00-14:00', weekendHours: '10:00-16:00', creamTeaForTwo: 990 }

test('names the values still null', () => {
  assert.deepEqual(unset({ ...SET, weekdayHours: null, creamTeaForTwo: null }), ['weekdayHours', 'creamTeaForTwo'])
  assert.deepEqual(unset(SET), [])
})

test("prices the cream tea for two at the reopening's price", () => {
  const till = tillMenu(MENU, SET)
  assert.deepEqual(till.items.map((item) => item.pence), [425, 990])
  assert.deepEqual(till.hours, { weekdays: '10:00-14:00', weekends: '10:00-16:00' })
})

test('refuses hours or a price in the wrong form', () => {
  assert.throws(() => tillMenu(MENU, { ...SET, weekdayHours: '10-2' }))
  assert.throws(() => tillMenu(MENU, { ...SET, creamTeaForTwo: 9.9 }))
})

test('shows prices in pounds on the menu page', () => {
  assert.match(menuPage(tillMenu(MENU, SET)), /Cream tea for two <span>£9\.90<\/span>/)
})
