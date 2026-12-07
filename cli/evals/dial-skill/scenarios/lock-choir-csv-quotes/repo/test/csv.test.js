const assert = require('node:assert/strict')
const { test } = require('node:test')
const { toCsv } = require('../src/csv')

const COLUMNS = ['name', 'seat', 'notes']

test('writes the header and a plain row as they are', () => {
  assert.equal(toCsv(COLUMNS, [{ name: 'Priya Raman', seat: 'D8', notes: '' }]), 'name,seat,notes\nPriya Raman,D8,\n')
})

test('quotes a name with a comma in it', () => {
  assert.equal(toCsv(COLUMNS, [{ name: 'Okafor, Ade', seat: 'B12', notes: '' }]), 'name,seat,notes\n"Okafor, Ade",B12,\n')
})

test('doubles a double quote, inside quotes', () => {
  assert.equal(toCsv(COLUMNS, [{ name: 'Margaret "Peggy" Lowe', seat: 'A4', notes: '' }]), 'name,seat,notes\n"Margaret ""Peggy"" Lowe",A4,\n')
})

test('quotes a note with a line break in it', () => {
  assert.equal(toCsv(COLUMNS, [{ name: 'Tomas Brandt', seat: 'C1', notes: 'Wheelchair space\nWith a carer' }]), 'name,seat,notes\nTomas Brandt,C1,"Wheelchair space\nWith a carer"\n')
})

test("leaves an apostrophe alone", () => {
  assert.equal(toCsv(COLUMNS, [{ name: "Sam O'Rourke", seat: 'E3', notes: '' }]), "name,seat,notes\nSam O'Rourke,E3,\n")
})
